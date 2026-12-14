package participant

import (
	"context"
	"errors"

	"github.com/google/uuid"

	"github.com/ehamamrah/lamma/backend/internal/access"
	"github.com/ehamamrah/lamma/backend/internal/meeting"
)

// RegisterHost creates the meeting creator's participant; it runs inside the
// meeting-creation transaction (implements meeting.HostRegistrar).
func (s *Service) RegisterHost(ctx context.Context, meetingID uuid.UUID, name string, origin []byte) (meeting.Host, error) {
	token, hash, err := access.NewSessionToken()
	if err != nil {
		return meeting.Host{}, err
	}
	p, err := s.d.Store.Insert(ctx, NewParticipant{
		MeetingID: meetingID, DisplayName: name, Role: access.RoleHost,
		Status: access.StatusAdmitted, Origin: origin, SessionHash: hash,
	})
	if err != nil {
		return meeting.Host{}, err
	}
	return meeting.Host{ParticipantID: p.ID, Token: token}, nil
}

// Admit moves a waiting participant into the meeting. There is no participant
// cap; the per-origin lease cap is checked when they request a token.
func (s *Service) Admit(ctx context.Context, meetingID, actor, target uuid.UUID) error {
	return s.decide(ctx, meetingID, actor, target, access.StatusAdmitted, "admit")
}

// Deny rejects a waiting participant.
func (s *Service) Deny(ctx context.Context, meetingID, actor, target uuid.UUID) error {
	return s.decide(ctx, meetingID, actor, target, access.StatusDenied, "deny")
}

func (s *Service) decide(ctx context.Context, meetingID, actor, target uuid.UUID, to access.Status, action string) error {
	_, err := s.d.Store.Transition(ctx, Transition{
		MeetingID: meetingID, ID: target, To: to,
		From: []access.Status{access.StatusWaiting}, Actor: &actor, Action: action,
	})
	if errors.Is(err, errNotFound) {
		return errNotWaiting
	}
	if err != nil {
		return err
	}
	s.d.Notifier.Decided(context.WithoutCancel(ctx), to, target)
	return nil
}

// DenyAllWaiting clears the waiting room in one action.
func (s *Service) DenyAllWaiting(ctx context.Context, meetingID, actor uuid.UUID) (int, error) {
	ids, err := s.d.Store.DenyAllWaiting(ctx, meetingID, actor)
	if err != nil {
		return 0, err
	}
	s.d.Notifier.Decided(context.WithoutCancel(ctx), access.StatusDenied, ids...)
	return len(ids), nil
}

// RequireReverify runs in the host's password-change transaction: guests who
// are not connected (admitted with a closed tab, or waiting) must give the
// new password to come back. It returns their IDs; the caller passes them to
// NotifyLeft after commit, so waiting screens are told they are out.
func (s *Service) RequireReverify(ctx context.Context, meetingID uuid.UUID) ([]uuid.UUID, error) {
	return s.d.Store.RequireReverify(ctx, meetingID)
}

// NotifyLeft tells waiting screens the given participants are out (after commit).
func (s *Service) NotifyLeft(ctx context.Context, ids []uuid.UUID) {
	s.d.Notifier.Decided(context.WithoutCancel(ctx), access.StatusLeft, ids...)
}

// Remove revokes a guest's session in a single guarded statement (hosts can
// never match; co-hosts only when allowCohost). The caller (moderation) then
// removes the participant from LiveKit; the webhook guard and reconciler
// cover failures.
func (s *Service) Remove(ctx context.Context, meetingID, actor, target uuid.UUID, allowCohost bool) error {
	previous, err := s.d.Store.RemoveGuest(ctx, meetingID, actor, target, allowCohost)
	if errors.Is(err, errNotFound) {
		return s.explainNotRemovable(ctx, meetingID, target)
	}
	if err == nil && previous == access.StatusWaiting {
		s.d.Notifier.Decided(context.WithoutCancel(ctx), access.StatusDenied, target)
	}
	return err
}

func (s *Service) explainNotRemovable(ctx context.Context, meetingID, target uuid.UUID) error {
	cur, err := s.d.Store.Get(ctx, meetingID, target)
	switch {
	case err != nil:
		return errNotFound
	case cur.Role == access.RoleHost:
		return errCannotRemoveHost
	case cur.Role == access.RoleCohost:
		return errCannotRemoveCo
	}
	return errNotFound
}

// Leave releases the caller's seat. The session is kept so the caller can
// rejoin; hosts and co-hosts keep their admitted status (PLAN.md A9).
func (s *Service) Leave(ctx context.Context, pr access.Principal) error {
	return s.d.Tx.InTx(ctx, func(ctx context.Context) error {
		if err := s.d.Store.ReleaseLease(ctx, pr.ParticipantID); err != nil || pr.Role.Moderates() {
			return err
		}
		_, err := s.d.Store.Transition(ctx, Transition{
			MeetingID: pr.MeetingID, ID: pr.ParticipantID, To: access.StatusLeft,
			From: []access.Status{access.StatusAdmitted, access.StatusWaiting},
		})
		if errors.Is(err, errNotFound) {
			return nil // already left / removed: leaving is idempotent
		}
		return err
	})
}

// ListWaiting returns fresh waiting participants (max 100).
func (s *Service) ListWaiting(ctx context.Context, meetingID uuid.UUID) ([]Participant, error) {
	return s.d.Store.ListWaiting(ctx, meetingID)
}

// RecordMute audits a host mute action against a participant of the meeting.
func (s *Service) RecordMute(ctx context.Context, meetingID, actor, target uuid.UUID) error {
	if _, err := s.d.Store.Get(ctx, meetingID, target); err != nil {
		return err
	}
	return s.d.Store.Audit(ctx, meetingID, actor, "mute", target)
}

// CurrentStatus returns the caller's status (waiting-room stream).
func (s *Service) CurrentStatus(ctx context.Context, pr access.Principal) (access.Status, error) {
	p, err := s.d.Store.Get(ctx, pr.MeetingID, pr.ParticipantID)
	return p.Status, err
}

// RoleOf returns a participant's role in the meeting.
func (s *Service) RoleOf(ctx context.Context, meetingID, id uuid.UUID) (access.Role, error) {
	p, err := s.d.Store.Get(ctx, meetingID, id)
	return p.Role, err
}

// SetRole makes an admitted guest a co-host, or a co-host a guest again
// (audited). At most maxCohosts co-hosts; only the host calls this, so the
// count cannot race with another promotion.
func (s *Service) SetRole(ctx context.Context, meetingID, actor, target uuid.UUID, role access.Role) (Participant, error) {
	if role != access.RoleCohost && role != access.RoleGuest {
		return Participant{}, errInvalidRole
	}
	if role == access.RoleCohost {
		n, err := s.d.Store.CountCohosts(ctx, meetingID)
		if err != nil {
			return Participant{}, err
		}
		if n >= maxCohosts {
			return Participant{}, errTooManyCohosts
		}
	}
	p, err := s.d.Store.SetGuestRole(ctx, meetingID, actor, target, role)
	if errors.Is(err, errNotFound) {
		return Participant{}, errNotEligible
	}
	return p, err
}

// TransferHost hands the host role to an admitted participant; the old host
// stays on as a co-host. One transaction, audited.
func (s *Service) TransferHost(ctx context.Context, meetingID, from, to uuid.UUID) (Participant, error) {
	p, err := s.d.Store.TransferHost(ctx, meetingID, from, to)
	if errors.Is(err, errNotFound) {
		return Participant{}, errNotEligible
	}
	return p, err
}
