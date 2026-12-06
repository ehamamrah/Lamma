package meeting

import (
	"context"

	"github.com/google/uuid"

	"github.com/ehamamrah/lamma/backend/internal/platform/apperr"
)

// Settings is a partial update; nil fields are unchanged.
type Settings struct {
	Locked      *bool
	WaitingRoom *bool
	// Password is the host's plaintext: non-empty sets or replaces the
	// password, "" removes it. It never reaches the store unhashed.
	Password *string
}

// Empty reports whether no field is set.
func (s Settings) Empty() bool { return s.Locked == nil && s.WaitingRoom == nil && s.Password == nil }

// storedSettings is what the store writes: a password change as its hash.
type storedSettings struct {
	Locked         *bool
	WaitingRoom    *bool
	ChangePassword bool
	PasswordHash   string // "" with ChangePassword removes the password
}

// UpdateSettings applies host settings and records audit events in the same
// transaction. Authorization is the caller's (moderation) responsibility.
// argon2 runs before the transaction, so the meeting row is never locked
// while hashing (ADR-020). alsoInTx, when non-nil, runs in that same
// transaction after the update, so dependent changes commit or fail with it.
func (s *Service) UpdateSettings(ctx context.Context, meetingID, actor uuid.UUID, in Settings,
	alsoInTx func(ctx context.Context) error,
) (Meeting, error) {
	if in.Empty() {
		return Meeting{}, apperr.New(apperr.KindInvalid, "empty_update", "Nothing to update.")
	}
	stored := storedSettings{Locked: in.Locked, WaitingRoom: in.WaitingRoom}
	if in.Password != nil {
		hash, err := s.newPasswordHash(ctx, *in.Password)
		if err != nil {
			return Meeting{}, err
		}
		stored.ChangePassword, stored.PasswordHash = true, hash
	}
	var m Meeting
	err := s.tx.InTx(ctx, func(ctx context.Context) error {
		var err error
		if m, err = s.store.UpdateSettings(ctx, meetingID, actor, stored); err != nil || alsoInTx == nil {
			return err
		}
		return alsoInTx(ctx)
	})
	return m, err
}

// newPasswordHash validates and hashes a new password; "" means none.
func (s *Service) newPasswordHash(ctx context.Context, pw string) (string, error) {
	if pw == "" {
		return "", nil
	}
	if !ValidPassword(pw) {
		return "", ErrInvalidPassword
	}
	return s.hasher.Hash(ctx, pw)
}

// End ends the meeting for everyone. It reports false if it had already ended.
func (s *Service) End(ctx context.Context, meetingID, actor uuid.UUID) (bool, error) {
	return s.store.End(ctx, meetingID, &actor)
}

func errNotFound() error { return apperr.ErrNotFound }

// LockForEntry share-locks an open meeting for the caller's transaction (it
// joins the transaction carried by ctx) and returns what a join must re-check.
func (s *Service) LockForEntry(ctx context.Context, id uuid.UUID) (EntryState, error) {
	return s.store.LockForEntry(ctx, id)
}

// MarkPasswordAttacked flags the meeting until the host changes the password.
func (s *Service) MarkPasswordAttacked(ctx context.Context, id uuid.UUID) error {
	return s.store.MarkPasswordAttacked(ctx, id)
}

// GetOpenByID returns an active, unexpired meeting.
func (s *Service) GetOpenByID(ctx context.Context, id uuid.UUID) (Meeting, error) {
	return s.store.GetOpenByID(ctx, id)
}

// IsOpen reports whether the meeting is active and unexpired.
func (s *Service) IsOpen(ctx context.Context, id uuid.UUID) (bool, error) {
	return s.store.IsOpen(ctx, id)
}

// MarkRoomCreated records that the LiveKit room exists.
func (s *Service) MarkRoomCreated(ctx context.Context, id uuid.UUID) error {
	return s.store.MarkRoomCreated(ctx, id)
}

// ClearRoomCreated records that the LiveKit room is gone.
func (s *Service) ClearRoomCreated(ctx context.Context, id uuid.UUID) error {
	return s.store.ClearRoomCreated(ctx, id)
}

// MarkRoomClosed records a confirmed room deletion after the meeting ended.
func (s *Service) MarkRoomClosed(ctx context.Context, id uuid.UUID) error {
	return s.store.MarkRoomClosed(ctx, id)
}

// ReopenRoomForClosing schedules an ended meeting's room for deletion again.
func (s *Service) ReopenRoomForClosing(ctx context.Context, id uuid.UUID) error {
	return s.store.ReopenRoomForClosing(ctx, id)
}
