package participant

import (
	"context"
	"errors"
	"log/slog"
	"time"

	"github.com/google/uuid"

	"github.com/ehamamrah/lamma/backend/internal/access"
	"github.com/ehamamrah/lamma/backend/internal/platform/apperr"
)

// SeatStore is the persistence port for seat leases.
type SeatStore interface {
	LockOrigin(ctx context.Context, meetingID uuid.UUID, origin []byte) error
	Get(ctx context.Context, meetingID, id uuid.UUID) (Participant, error)
	CountUnconnected(ctx context.Context, meetingID, exclude uuid.UUID, origin []byte) (int64, error)
	ClaimLease(ctx context.Context, id uuid.UUID, ttl time.Duration) (leaseCount int, inRoom bool, err error)
	AnyoneInRoom(ctx context.Context, meetingID uuid.UUID) (bool, error)
}

// SeatMeetings is the subset of the meeting module seats need.
type SeatMeetings interface {
	MarkRoomCreated(ctx context.Context, id uuid.UUID) error
}

// Rooms creates LiveKit rooms (idempotent).
type Rooms interface {
	EnsureRoom(ctx context.Context, room string) error
}

// Grant describes a LiveKit token to sign.
type Grant struct {
	Room     string
	Identity string
	Name     string
	Role     string
}

// TokenSigner signs LiveKit access tokens locally.
type TokenSigner interface {
	Sign(g Grant) (token string, expiresAt time.Time, err error)
}

// SeatDeps groups the seat dependencies.
type SeatDeps struct {
	Store    SeatStore
	Meetings SeatMeetings
	Rooms    Rooms
	Signer   TokenSigner
	Tx       Transactor
	LeaseTTL time.Duration
}

// Seats issues LiveKit tokens backed by seat leases (PLAN.md §6, ADR-013).
type Seats struct {
	d SeatDeps
}

// NewSeats creates Seats.
func NewSeats(d SeatDeps) *Seats { return &Seats{d: d} }

// TokenGrant is a signed LiveKit token for the caller.
type TokenGrant struct {
	Token     string
	ExpiresAt time.Time
}

// IssueToken ensures the room exists, then claims a seat lease and signs a
// token whose lifetime equals the lease. The room comes first so a LiveKit
// outage never consumes lease attempts; the seat transaction makes no network
// calls.
// The session lookup already proved the meeting open (route policy).
func (s *Seats) IssueToken(ctx context.Context, pr access.Principal) (TokenGrant, error) {
	if err := s.ensureRoom(ctx, pr.MeetingID); err != nil {
		return TokenGrant{}, err
	}
	if err := s.claimSeat(ctx, pr); err != nil {
		return TokenGrant{}, err
	}
	token, exp, err := s.d.Signer.Sign(Grant{
		Room: pr.MeetingID.String(), Identity: pr.ParticipantID.String(), Name: pr.DisplayName, Role: string(pr.Role),
	})
	if err != nil {
		return TokenGrant{}, err
	}
	return TokenGrant{Token: token, ExpiresAt: exp}, nil
}

// claimSeat reserves the caller's seat. Meetings have no participant cap; the
// lease only bounds unconnected tokens per network. Hosts are exempt so they
// can always rejoin to moderate, and nothing locks the meeting row.
func (s *Seats) claimSeat(ctx context.Context, pr access.Principal) error {
	return s.d.Tx.InTx(ctx, func(ctx context.Context) error {
		host := pr.Role == access.RoleHost
		if !host {
			if err := s.checkPending(ctx, pr); err != nil {
				return err
			}
		}
		leases, inRoom, err := s.d.Store.ClaimLease(ctx, pr.ParticipantID, s.d.LeaseTTL)
		if err == nil && !host && !inRoom && leases > maxLeasesWithoutConnecting {
			return errTooManyPending
		}
		return err
	})
}

// checkPending enforces the per-origin cap on leased-but-unconnected seats,
// so one network cannot mint tokens in bulk. Guests already connected skip
// it; the rest are serialised per meeting and network only.
func (s *Seats) checkPending(ctx context.Context, pr access.Principal) error {
	cur, err := s.d.Store.Get(ctx, pr.MeetingID, pr.ParticipantID)
	if err != nil || cur.InRoom {
		return err
	}
	if err := s.d.Store.LockOrigin(ctx, pr.MeetingID, cur.OriginHash); err != nil {
		return err
	}
	unconnected, err := s.d.Store.CountUnconnected(ctx, pr.MeetingID, pr.ParticipantID, cur.OriginHash)
	if err != nil {
		return err
	}
	if unconnected >= maxUnconnectedPerOrigin {
		return errTooManyPending
	}
	return nil
}

// ensureRoomBudget caps CreateRoom (with its retries) on the token path, so a
// slow LiveKit costs one bounded wait and a retryable 503, not ~9s.
const ensureRoomBudget = 4 * time.Second

// ensureRoom calls CreateRoom unless someone is connected (then the room
// certainly exists); a lost room_finished webhook can never strand a meeting.
func (s *Seats) ensureRoom(ctx context.Context, meetingID uuid.UUID) error {
	busy, err := s.d.Store.AnyoneInRoom(ctx, meetingID)
	if err != nil {
		slog.DebugContext(ctx, "room occupancy check failed", slog.Any("error", err))
	}
	if busy {
		return nil
	}
	rctx, cancel := context.WithTimeout(ctx, ensureRoomBudget)
	defer cancel()
	if err := s.d.Rooms.EnsureRoom(rctx, meetingID.String()); err != nil {
		slog.WarnContext(ctx, "ensure room failed", slog.Any("error", err))
		return liveKitError(err)
	}
	return s.d.Meetings.MarkRoomCreated(ctx, meetingID)
}

func liveKitError(err error) error {
	var appErr *apperr.Error
	if errors.As(err, &appErr) {
		return appErr
	}
	return apperr.ErrLiveKitDown.WithRetry(5 * time.Second)
}
