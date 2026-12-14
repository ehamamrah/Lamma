// Package moderation orchestrates host actions. It owns no tables (ADR-012):
// it authorizes the host, asks the owning module to change state (which also
// writes the audit record), then applies the LiveKit side effect after the
// commit with a context the client cannot cancel.
package moderation

import (
	"context"
	"errors"
	"log/slog"
	"time"

	"github.com/google/uuid"

	"github.com/ehamamrah/lamma/backend/internal/access"
	"github.com/ehamamrah/lamma/backend/internal/meeting"
	"github.com/ehamamrah/lamma/backend/internal/participant"
	"github.com/ehamamrah/lamma/backend/internal/platform/apperr"
)

// Participants is implemented by the participant module.
type Participants interface {
	Admit(ctx context.Context, meetingID, actor, target uuid.UUID) error
	Deny(ctx context.Context, meetingID, actor, target uuid.UUID) error
	Remove(ctx context.Context, meetingID, actor, target uuid.UUID, allowCohost bool) error
	RoleOf(ctx context.Context, meetingID, id uuid.UUID) (access.Role, error)
	SetRole(ctx context.Context, meetingID, actor, target uuid.UUID, role access.Role) (participant.Participant, error)
	TransferHost(ctx context.Context, meetingID, from, to uuid.UUID) (participant.Participant, error)
	DenyAllWaiting(ctx context.Context, meetingID, actor uuid.UUID) (int, error)
	ListWaiting(ctx context.Context, meetingID uuid.UUID) ([]participant.Participant, error)
	RecordMute(ctx context.Context, meetingID, actor, target uuid.UUID) error
	RequireReverify(ctx context.Context, meetingID uuid.UUID) ([]uuid.UUID, error)
	NotifyLeft(ctx context.Context, ids []uuid.UUID)
}

// Meetings is implemented by the meeting module.
type Meetings interface {
	UpdateSettings(ctx context.Context, meetingID, actor uuid.UUID, s meeting.Settings,
		alsoInTx func(ctx context.Context) error) (meeting.Meeting, error)
	End(ctx context.Context, meetingID, actor uuid.UUID) (bool, error)
	MarkRoomClosed(ctx context.Context, id uuid.UUID) error
}

// Room is the LiveKit side of moderation.
type Room interface {
	RemoveParticipant(ctx context.Context, room, identity string) error
	MuteSource(ctx context.Context, room, identity, source string) error
	SetRole(ctx context.Context, room, identity, role string) error
	DeleteRoom(ctx context.Context, room string) error
}

// ChatHistory is cleared when a meeting ends.
type ChatHistory interface {
	Clear(ctx context.Context, meetingID uuid.UUID)
}

// Service implements host moderation.
type Service struct {
	parts    Participants
	meetings Meetings
	room     Room
	chat     ChatHistory
	timeout  time.Duration
}

// NewService creates the moderation service.
func NewService(p Participants, m Meetings, r Room, c ChatHistory, liveKitTimeout time.Duration) *Service {
	return &Service{parts: p, meetings: m, room: r, chat: c, timeout: liveKitTimeout}
}

// Result reports whether a LiveKit side effect was deferred to the reconciler.
type Result struct {
	LiveKitPending bool
}

// authorize re-checks the policy (defense in depth on top of middleware).
func authorize(pr access.Principal, a access.Action) error {
	if !access.Can(pr, a, time.Now()) {
		return apperr.ErrForbidden
	}
	return nil
}

// Admit admits a waiting participant.
func (s *Service) Admit(ctx context.Context, pr access.Principal, target uuid.UUID) error {
	if err := authorize(pr, access.ActionModerate); err != nil {
		return err
	}
	return s.parts.Admit(ctx, pr.MeetingID, pr.ParticipantID, target)
}

// Deny rejects a waiting participant.
func (s *Service) Deny(ctx context.Context, pr access.Principal, target uuid.UUID) error {
	if err := authorize(pr, access.ActionModerate); err != nil {
		return err
	}
	return s.parts.Deny(ctx, pr.MeetingID, pr.ParticipantID, target)
}

// DenyAllWaiting clears the waiting room.
func (s *Service) DenyAllWaiting(ctx context.Context, pr access.Principal) (int, error) {
	if err := authorize(pr, access.ActionModerate); err != nil {
		return 0, err
	}
	return s.parts.DenyAllWaiting(ctx, pr.MeetingID, pr.ParticipantID)
}

// ListWaiting lists the waiting room.
func (s *Service) ListWaiting(ctx context.Context, pr access.Principal) ([]participant.Participant, error) {
	if err := authorize(pr, access.ActionModerate); err != nil {
		return nil, err
	}
	return s.parts.ListWaiting(ctx, pr.MeetingID)
}

// Remove revokes the target's session, then disconnects them from LiveKit.
func (s *Service) Remove(ctx context.Context, pr access.Principal, target uuid.UUID) (Result, error) {
	if err := authorize(pr, access.ActionModerate); err != nil {
		return Result{}, err
	}
	if target == pr.ParticipantID {
		return Result{}, apperr.New(apperr.KindInvalid, "cannot_remove_self", "You cannot remove yourself.")
	}
	allowCohost := pr.Role == access.RoleHost
	if err := s.parts.Remove(ctx, pr.MeetingID, pr.ParticipantID, target, allowCohost); err != nil {
		return Result{}, err
	}
	err := s.afterCommit(ctx, func(ctx context.Context) error {
		return s.room.RemoveParticipant(ctx, pr.MeetingID.String(), target.String())
	})
	return Result{LiveKitPending: err != nil}, nil
}

// Mute server-mutes a source of the target. Hosts cannot unmute others, and
// co-hosts can mute guests only.
func (s *Service) Mute(ctx context.Context, pr access.Principal, target uuid.UUID, source string) error {
	if err := authorize(pr, access.ActionModerate); err != nil {
		return err
	}
	if err := s.mayMute(ctx, pr, target); err != nil {
		return err
	}
	if err := s.room.MuteSource(ctx, pr.MeetingID.String(), target.String(), source); err != nil {
		return err
	}
	return s.parts.RecordMute(ctx, pr.MeetingID, pr.ParticipantID, target)
}

var errCohostMute = apperr.New(apperr.KindForbidden, "cannot_mute_moderator", "Co-hosts can mute guests only.")

func (s *Service) mayMute(ctx context.Context, pr access.Principal, target uuid.UUID) error {
	if pr.Role == access.RoleHost {
		return nil
	}
	role, err := s.parts.RoleOf(ctx, pr.MeetingID, target)
	if err == nil && role != access.RoleGuest {
		return errCohostMute
	}
	return err
}

// UpdateSettings locks/unlocks the meeting, toggles the waiting room, or
// sets, changes or removes the password.
func (s *Service) UpdateSettings(ctx context.Context, pr access.Principal, in meeting.Settings) (meeting.Meeting, error) {
	if err := authorize(pr, access.ActionModerate); err != nil {
		return meeting.Meeting{}, err
	}
	if in.Password == nil || *in.Password == "" {
		return s.meetings.UpdateSettings(ctx, pr.MeetingID, pr.ParticipantID, in, nil)
	}
	// A new password: guests not connected right now must give it to return.
	// Both commit together, so the old password can never resume a session.
	var out []uuid.UUID
	m, err := s.meetings.UpdateSettings(ctx, pr.MeetingID, pr.ParticipantID, in, func(ctx context.Context) error {
		var err error
		out, err = s.parts.RequireReverify(ctx, pr.MeetingID)
		return err
	})
	if err == nil {
		s.parts.NotifyLeft(ctx, out)
	}
	return m, err
}

// End ends the meeting for everyone and closes the LiveKit room. If LiveKit
// is unavailable the reconciler closes the room later.
func (s *Service) End(ctx context.Context, pr access.Principal) (Result, error) {
	if err := authorize(pr, access.ActionEnd); err != nil {
		return Result{}, err
	}
	if _, err := s.meetings.End(ctx, pr.MeetingID, pr.ParticipantID); err != nil {
		return Result{}, err
	}
	s.chat.Clear(context.WithoutCancel(ctx), pr.MeetingID)
	err := s.afterCommit(ctx, func(ctx context.Context) error {
		if err := s.room.DeleteRoom(ctx, pr.MeetingID.String()); err != nil {
			return err
		}
		return s.meetings.MarkRoomClosed(ctx, pr.MeetingID)
	})
	return Result{LiveKitPending: err != nil}, nil
}

// afterCommit runs a side effect that a client disconnect must not skip.
func (s *Service) afterCommit(ctx context.Context, fn func(context.Context) error) error {
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 3*s.timeout)
	defer cancel()
	err := fn(ctx)
	if err != nil {
		slog.WarnContext(ctx, "livekit side effect deferred to reconciler", slog.Any("error", err))
	}
	return err
}

var errSelf = apperr.New(apperr.KindInvalid, "cannot_target_self", "Choose someone else.")

// SetRole makes a guest a co-host or a co-host a guest (host only), then
// updates their LiveKit metadata so every client sees it at once.
func (s *Service) SetRole(ctx context.Context, pr access.Principal, target uuid.UUID, role access.Role) error {
	if err := authorize(pr, access.ActionRoles); err != nil {
		return err
	}
	if _, err := s.parts.SetRole(ctx, pr.MeetingID, pr.ParticipantID, target, role); err != nil {
		return err
	}
	s.publishRoles(ctx, pr.MeetingID, map[uuid.UUID]access.Role{target: role})
	return nil
}

// TransferHost hands the host role to target; the caller becomes a co-host.
func (s *Service) TransferHost(ctx context.Context, pr access.Principal, target uuid.UUID) error {
	if err := authorize(pr, access.ActionRoles); err != nil {
		return err
	}
	if target == pr.ParticipantID {
		return errSelf
	}
	if _, err := s.parts.TransferHost(ctx, pr.MeetingID, pr.ParticipantID, target); err != nil {
		return err
	}
	s.publishRoles(ctx, pr.MeetingID, map[uuid.UUID]access.Role{
		target: access.RoleHost, pr.ParticipantID: access.RoleCohost,
	})
	return nil
}

// publishRoles pushes committed role changes to LiveKit. Best effort: a
// participant who misses it gets the role from the database with their next
// token, and the API authorizes every action from the database anyway.
func (s *Service) publishRoles(ctx context.Context, meetingID uuid.UUID, roles map[uuid.UUID]access.Role) {
	_ = s.afterCommit(ctx, func(ctx context.Context) error {
		var errs []error
		for id, role := range roles {
			errs = append(errs, s.room.SetRole(ctx, meetingID.String(), id.String(), string(role)))
		}
		return errors.Join(errs...)
	})
}
