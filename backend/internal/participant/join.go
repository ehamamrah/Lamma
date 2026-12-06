package participant

import (
	"context"
	"fmt"
	"log/slog"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"

	"github.com/ehamamrah/lamma/backend/internal/access"
	"github.com/ehamamrah/lamma/backend/internal/meeting"
	"github.com/ehamamrah/lamma/backend/internal/platform/text"
)

// JoinInput is a join request. Session is set when the caller already holds a
// valid session for this meeting (idempotent resume).
type JoinInput struct {
	Code        string
	DisplayName string
	Password    string
	Origin      []byte
	IPKey       string // address identity (IPv4, IPv6 /64)
	NetKey      string // network identity (IPv4, IPv6 /48)
	Session     *access.Principal
}

// JoinResult is the caller's participant; Token is set only for new sessions.
type JoinResult struct {
	Participant Participant
	Meeting     meeting.Meeting
	Token       string
}

// gate is the password hash the caller was checked against ("" for none),
// carried into the entry transaction and re-checked there under the meeting
// row lock.
type gate struct {
	hash string
}

// Join admits the caller, puts them in the waiting room, or resumes an
// existing session (PLAN.md §9).
func (s *Service) Join(ctx context.Context, in JoinInput) (JoinResult, error) {
	m, err := s.d.Meetings.Lookup(ctx, in.Code)
	if err != nil {
		return JoinResult{}, err
	}
	if in.Session != nil && in.Session.MeetingID == m.ID {
		return s.resume(ctx, m, *in.Session, in)
	}
	return s.joinNew(ctx, m, in)
}

func (s *Service) joinNew(ctx context.Context, m meeting.Meeting, in JoinInput) (JoinResult, error) {
	name, ok := text.Clean(in.DisplayName, 1, 40)
	if !ok {
		return JoinResult{}, errInvalidName
	}
	if m.Locked {
		return JoinResult{}, errLocked
	}
	g, err := s.passwordGate(ctx, m, in)
	if err != nil {
		return JoinResult{}, err
	}
	return s.insertNew(ctx, m, NewParticipant{
		MeetingID: m.ID, DisplayName: name, Role: access.RoleGuest, Origin: in.Origin,
	}, g)
}

func (s *Service) insertNew(ctx context.Context, m meeting.Meeting, n NewParticipant, g gate) (JoinResult, error) {
	token, hash, err := access.NewSessionToken()
	if err != nil {
		return JoinResult{}, err
	}
	n.SessionHash = hash
	p, err := s.insertGuest(ctx, m.ID, n, g)
	if err != nil {
		return JoinResult{}, err
	}
	s.afterEntry(ctx, p)
	return JoinResult{Participant: p, Meeting: m, Token: token}, nil
}

// passwordGate verifies the password, if the meeting has one.
func (s *Service) passwordGate(ctx context.Context, m meeting.Meeting, in JoinInput) (gate, error) {
	if !m.RequiresPassword() {
		return gate{}, nil
	}
	return gate{hash: m.PasswordHash}, s.checkPassword(ctx, m, in)
}

// checkPassword consumes rate-limit units BEFORE running argon2, so parallel
// bursts cannot bypass the limits (PLAN.md §11).
func (s *Service) checkPassword(ctx context.Context, m meeting.Meeting, in JoinInput) error {
	if err := s.chargePasswordAttempt(ctx, m, in); err != nil {
		return err
	}
	ok, err := s.d.Passwords.Verify(ctx, m.PasswordHash, in.Password)
	if err != nil {
		return err
	}
	if !ok {
		s.recordFailure(ctx, m.ID)
		return errInvalidPassword
	}
	return nil
}

// recordFailure counts a wrong password. Once the meeting's budget is spent
// it is flagged in Postgres until the host changes the password; until then
// even correct passwords wait for the host (SP9-1, SP10-1). Best effort.
func (s *Service) recordFailure(ctx context.Context, meetingID uuid.UUID) {
	s.d.PasswordFailures.Record(ctx, meetingID.String())
	if !s.d.PasswordFailures.Exceeded(ctx, meetingID.String()) {
		return
	}
	if err := s.d.Meetings.MarkPasswordAttacked(ctx, meetingID); err != nil {
		slog.WarnContext(ctx, "flag password attack failed", slog.Any("error", err))
	}
}

func (s *Service) chargePasswordAttempt(ctx context.Context, m meeting.Meeting, in JoinInput) error {
	if in.Password == "" {
		return errPasswordRequired
	}
	if utf8.RuneCountInString(in.Password) > meeting.MaxPasswordRunes {
		return errInvalidPassword // no budget spent and no argon2 on junk input
	}
	if err := s.d.PasswordLimit(ctx, in.IPKey+"|"+m.ID.String()); err != nil {
		return err
	}
	return s.d.PasswordNetLimit(ctx, in.NetKey)
}

// insertGuest decides admitted vs waiting under the meeting row lock, so lock,
// waiting-room and password changes made concurrently by the host are
// respected.
func (s *Service) insertGuest(ctx context.Context, meetingID uuid.UUID, n NewParticipant, g gate) (Participant, error) {
	var p Participant
	err := s.d.Tx.InTx(ctx, func(ctx context.Context) error {
		status, err := s.entryStatus(ctx, meetingID, n.Origin, g)
		if err != nil {
			return err
		}
		n.Status = status
		p, err = s.d.Store.Insert(ctx, n)
		return err
	})
	if err != nil {
		return Participant{}, fmt.Errorf("join: %w", err)
	}
	return p, nil
}

// entryStatus must run inside a transaction: it share-locks the meeting row.
// A password set, changed or removed after the caller's check fails the
// entry; the caller asks again (ADR-020).
func (s *Service) entryStatus(ctx context.Context, meetingID uuid.UUID, origin []byte, g gate) (access.Status, error) {
	e, err := s.d.Meetings.LockForEntry(ctx, meetingID)
	if err != nil {
		return "", err
	}
	switch {
	case e.Locked:
		return "", errLocked
	case e.PasswordHash != g.hash:
		return "", errPasswordChanged
	case !e.WaitingRoom && !heldBack(e, g):
		return access.StatusAdmitted, nil
	}
	return access.StatusWaiting, s.checkWaitingCaps(ctx, meetingID, origin, g.hash != "")
}

// heldBack: while the meeting is under attack, a password joiner waits for
// the host even with the right password (SP10-1).
func heldBack(e meeting.EntryState, g gate) bool { return e.UnderAttack && g.hash != "" }

// checkWaitingCaps runs under the origin's advisory lock, so the per-origin
// cap is exact; the meeting-wide total is a soft cap.
func (s *Service) checkWaitingCaps(ctx context.Context, meetingID uuid.UUID, origin []byte, verified bool) error {
	if err := s.d.Store.LockOrigin(ctx, meetingID, origin); err != nil {
		return err
	}
	byOrigin, total, err := s.d.Store.CountWaiting(ctx, meetingID, origin)
	if err != nil {
		return err
	}
	perOrigin := int64(maxWaitingPerOrigin)
	if verified {
		perOrigin = maxVerifiedWaitingPerOrigin
	}
	if byOrigin >= perOrigin || total >= maxWaitingPerMeeting {
		return errWaitingFull
	}
	return nil
}

// notifyTimeout bounds the best-effort host notification on the join path.
const notifyTimeout = time.Second

// afterEntry runs post-commit side effects: a waiting participant triggers a
// signal to the host only (not the whole room).
func (s *Service) afterEntry(ctx context.Context, p Participant) {
	if p.Status != access.StatusWaiting {
		return
	}
	host, err := s.d.Store.HostID(ctx, p.MeetingID)
	if err != nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), notifyTimeout)
	defer cancel()
	s.d.Notifier.Waiting(ctx, p.MeetingID, host)
}

// resume handles a join from a caller who already holds a session.
func (s *Service) resume(ctx context.Context, m meeting.Meeting, pr access.Principal, in JoinInput) (JoinResult, error) {
	cur, err := s.d.Store.Get(ctx, m.ID, pr.ParticipantID)
	if err != nil {
		return JoinResult{}, err
	}
	switch {
	case cur.Status == access.StatusRemoved:
		return JoinResult{}, errRemoved
	case cur.Status == access.StatusDenied:
		return JoinResult{}, errDenied
	case cur.Role == access.RoleHost, cur.Status == access.StatusAdmitted, cur.FreshWaiting(s.now()):
		return JoinResult{Participant: cur, Meeting: m}, nil
	}
	return s.reenterChecked(ctx, m, cur, in)
}

func (s *Service) reenterChecked(ctx context.Context, m meeting.Meeting, cur Participant, in JoinInput) (JoinResult, error) {
	g, err := s.reentryGate(ctx, m, cur, in)
	if err != nil {
		return JoinResult{}, err
	}
	p, err := s.reenter(ctx, cur, in.Origin, g)
	if err != nil {
		return JoinResult{}, err
	}
	s.afterEntry(ctx, p)
	return JoinResult{Participant: p, Meeting: m}, nil
}

// reentryGate asks a returning guest for the password again only if the host
// set or changed it after they first entered; admitted guests are never
// asked (they stay until removed).
func (s *Service) reentryGate(ctx context.Context, m meeting.Meeting, cur Participant, in JoinInput) (gate, error) {
	if m.RequiresPassword() && m.PasswordChangedAt.After(cur.CreatedAt) {
		return s.passwordGate(ctx, m, in)
	}
	return gate{hash: m.PasswordHash}, nil
}

// reenter re-evaluates a guest who left (or whose waiting entry went stale)
// against the current lock, waiting-room and password settings and caps.
func (s *Service) reenter(ctx context.Context, cur Participant, origin []byte, g gate) (Participant, error) {
	var p Participant
	err := s.d.Tx.InTx(ctx, func(ctx context.Context) error {
		status, err := s.entryStatus(ctx, cur.MeetingID, origin, g)
		if err != nil {
			return err
		}
		p, err = s.d.Store.Transition(ctx, Transition{
			MeetingID: cur.MeetingID, ID: cur.ID, To: status,
			From: []access.Status{access.StatusLeft, access.StatusWaiting},
		})
		return err
	})
	return p, err
}
