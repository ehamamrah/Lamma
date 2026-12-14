package moderation

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/ehamamrah/lamma/backend/internal/access"
	"github.com/ehamamrah/lamma/backend/internal/meeting"
	"github.com/ehamamrah/lamma/backend/internal/participant"
	"github.com/ehamamrah/lamma/backend/internal/platform/apperr"
)

type fakeParts struct {
	removed, admitted, reverified, notified int
	reverifyErr                             error
	roles                                   map[uuid.UUID]access.Role
	allowCohost                             bool
	transfers, roleChanges                  int
}

func (f *fakeParts) RoleOf(_ context.Context, _, id uuid.UUID) (access.Role, error) {
	if r, ok := f.roles[id]; ok {
		return r, nil
	}
	return access.RoleGuest, nil
}
func (f *fakeParts) SetRole(context.Context, uuid.UUID, uuid.UUID, uuid.UUID, access.Role) (participant.Participant, error) {
	f.roleChanges++
	return participant.Participant{}, nil
}
func (f *fakeParts) TransferHost(context.Context, uuid.UUID, uuid.UUID, uuid.UUID) (participant.Participant, error) {
	f.transfers++
	return participant.Participant{}, nil
}

func (f *fakeParts) Admit(context.Context, uuid.UUID, uuid.UUID, uuid.UUID) error {
	f.admitted++
	return nil
}
func (f *fakeParts) Deny(context.Context, uuid.UUID, uuid.UUID, uuid.UUID) error { return nil }
func (f *fakeParts) Remove(_ context.Context, _, _, _ uuid.UUID, allowCohost bool) error {
	f.allowCohost = allowCohost
	f.removed++
	return nil
}
func (f *fakeParts) DenyAllWaiting(context.Context, uuid.UUID, uuid.UUID) (int, error) { return 0, nil }
func (f *fakeParts) ListWaiting(context.Context, uuid.UUID) ([]participant.Participant, error) {
	return nil, nil
}
func (f *fakeParts) RecordMute(context.Context, uuid.UUID, uuid.UUID, uuid.UUID) error { return nil }
func (f *fakeParts) RequireReverify(context.Context, uuid.UUID) ([]uuid.UUID, error) {
	f.reverified++
	return nil, f.reverifyErr
}
func (f *fakeParts) NotifyLeft(context.Context, []uuid.UUID) { f.notified++ }

type fakeMeetings struct{ closed bool }

func (f *fakeMeetings) UpdateSettings(ctx context.Context, _, _ uuid.UUID, _ meeting.Settings,
	alsoInTx func(context.Context) error,
) (meeting.Meeting, error) {
	if alsoInTx != nil {
		return meeting.Meeting{}, alsoInTx(ctx)
	}
	return meeting.Meeting{}, nil
}
func (f *fakeMeetings) End(context.Context, uuid.UUID, uuid.UUID) (bool, error) { return true, nil }
func (f *fakeMeetings) MarkRoomClosed(context.Context, uuid.UUID) error         { f.closed = true; return nil }

type fakeRoom struct {
	err   error
	roles *[]string
}

func (f fakeRoom) SetRole(_ context.Context, _, identity, role string) error {
	if f.roles != nil {
		*f.roles = append(*f.roles, identity+"="+role)
	}
	return f.err
}

func (f fakeRoom) RemoveParticipant(context.Context, string, string) error  { return f.err }
func (f fakeRoom) MuteSource(context.Context, string, string, string) error { return f.err }
func (f fakeRoom) DeleteRoom(context.Context, string) error                 { return f.err }

type fakeChat struct{}

func (fakeChat) Clear(context.Context, uuid.UUID) {}

func principal(role access.Role) access.Principal {
	return access.Principal{ParticipantID: uuid.New(), MeetingID: uuid.New(), Role: role,
		Status: access.StatusAdmitted, MeetingActive: true, ExpiresAt: time.Now().Add(time.Hour)}
}

func TestGuestsCannotModerate(t *testing.T) {
	parts := &fakeParts{}
	svc := NewService(parts, &fakeMeetings{}, fakeRoom{}, fakeChat{}, time.Second)
	guest := principal(access.RoleGuest)
	ctx := context.Background()
	checks := []error{
		svc.Admit(ctx, guest, uuid.New()),
		svc.Mute(ctx, guest, uuid.New(), "microphone"),
	}
	_, err := svc.Remove(ctx, guest, uuid.New())
	checks = append(checks, err)
	_, err = svc.End(ctx, guest)
	checks = append(checks, err)
	_, err = svc.UpdateSettings(ctx, guest, meeting.Settings{})
	checks = append(checks, err)
	for i, err := range checks {
		if !apperr.IsKind(err, apperr.KindForbidden) {
			t.Fatalf("check %d: want forbidden, got %v", i, err)
		}
	}
	if parts.removed+parts.admitted != 0 {
		t.Fatal("no state may change for unauthorized callers")
	}
}

func TestHostCannotRemoveSelf(t *testing.T) {
	host := principal(access.RoleHost)
	svc := NewService(&fakeParts{}, &fakeMeetings{}, fakeRoom{}, fakeChat{}, time.Second)
	if _, err := svc.Remove(context.Background(), host, host.ParticipantID); err == nil {
		t.Fatal("removing self must be rejected")
	}
}

func TestLiveKitFailureIsDeferredNotFailed(t *testing.T) {
	tests := []struct {
		name        string
		roomErr     error
		wantPending bool
	}{
		{"livekit ok", nil, false},
		{"livekit down", errors.New("unavailable"), true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			meetings := &fakeMeetings{}
			svc := NewService(&fakeParts{}, meetings, fakeRoom{err: tt.roomErr}, fakeChat{}, 10*time.Millisecond)
			res, err := svc.End(context.Background(), principal(access.RoleHost))
			if err != nil || res.LiveKitPending != tt.wantPending || meetings.closed == tt.wantPending {
				t.Fatalf("res=%+v err=%v closed=%v", res, err, meetings.closed)
			}
		})
	}
}

// SP10-2: a new password sends disconnected guests back through the check;
// removing it or other settings changes do not.
func TestNewPasswordRequiresReverify(t *testing.T) {
	pw, none, on := "brand-new-pass", "", true
	tests := []struct {
		name string
		in   meeting.Settings
		want int
	}{
		{"new password", meeting.Settings{Password: &pw}, 1},
		{"password removed", meeting.Settings{Password: &none}, 0},
		{"lock only", meeting.Settings{Locked: &on}, 0},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			parts := &fakeParts{}
			svc := NewService(parts, &fakeMeetings{}, fakeRoom{}, fakeChat{}, time.Second)
			if _, err := svc.UpdateSettings(context.Background(), principal(access.RoleHost), tt.in); err != nil {
				t.Fatal(err)
			}
			if parts.reverified != tt.want || parts.notified != tt.want {
				t.Fatalf("reverify=%d notify=%d, want %d", parts.reverified, parts.notified, tt.want)
			}
		})
	}
}

// Review A6: if revoking disconnected guests fails, the password change must
// fail with it (one transaction) and nobody is notified.
func TestReverifyFailureFailsPasswordChange(t *testing.T) {
	pw := "brand-new-pass"
	parts := &fakeParts{reverifyErr: errors.New("db down")}
	svc := NewService(parts, &fakeMeetings{}, fakeRoom{}, fakeChat{}, time.Second)
	if _, err := svc.UpdateSettings(context.Background(), principal(access.RoleHost), meeting.Settings{Password: &pw}); err == nil {
		t.Fatal("password change succeeded although reverify failed")
	}
	if parts.notified != 0 {
		t.Fatal("waiters notified for a change that did not commit")
	}
}

func TestOnlyTheHostChangesRoles(t *testing.T) {
	parts := &fakeParts{}
	svc := NewService(parts, &fakeMeetings{}, fakeRoom{}, fakeChat{}, time.Second)
	ctx := context.Background()
	for _, role := range []access.Role{access.RoleGuest, access.RoleCohost} {
		pr := principal(role)
		err1 := svc.SetRole(ctx, pr, uuid.New(), access.RoleCohost)
		err2 := svc.TransferHost(ctx, pr, uuid.New())
		_, err3 := svc.End(ctx, pr)
		for i, err := range []error{err1, err2, err3} {
			if !apperr.IsKind(err, apperr.KindForbidden) {
				t.Fatalf("%s check %d: want forbidden, got %v", role, i, err)
			}
		}
	}
	if parts.roleChanges+parts.transfers != 0 {
		t.Fatal("no role may change for non-hosts")
	}
}

func TestCohostsModerateGuestsOnly(t *testing.T) {
	host, other := uuid.New(), uuid.New()
	parts := &fakeParts{roles: map[uuid.UUID]access.Role{host: access.RoleHost, other: access.RoleCohost}}
	svc := NewService(parts, &fakeMeetings{}, fakeRoom{}, fakeChat{}, time.Second)
	ctx := context.Background()
	co := principal(access.RoleCohost)
	if err := svc.Admit(ctx, co, uuid.New()); err != nil {
		t.Fatalf("co-hosts admit: %v", err)
	}
	if err := svc.Mute(ctx, co, uuid.New(), "microphone"); err != nil {
		t.Fatalf("co-hosts mute guests: %v", err)
	}
	for _, target := range []uuid.UUID{host, other} {
		if err := svc.Mute(ctx, co, target, "microphone"); !apperr.IsKind(err, apperr.KindForbidden) {
			t.Fatalf("co-host muting a moderator: want forbidden, got %v", err)
		}
	}
	if _, err := svc.Remove(ctx, co, uuid.New()); err != nil || parts.allowCohost {
		t.Fatalf("co-hosts remove guests only (err %v, allowCohost %v)", err, parts.allowCohost)
	}
	if _, err := svc.Remove(ctx, principal(access.RoleHost), other); err != nil || !parts.allowCohost {
		t.Fatal("the host may remove co-hosts")
	}
}

func TestTransferUpdatesBothRolesInLiveKit(t *testing.T) {
	var roles []string
	parts := &fakeParts{}
	svc := NewService(parts, &fakeMeetings{}, fakeRoom{roles: &roles}, fakeChat{}, time.Second)
	host := principal(access.RoleHost)
	if err := svc.TransferHost(context.Background(), host, host.ParticipantID); err == nil {
		t.Fatal("transferring to yourself must be rejected")
	}
	target := uuid.New()
	if err := svc.TransferHost(context.Background(), host, target); err != nil {
		t.Fatal(err)
	}
	if parts.transfers != 1 || len(roles) != 2 {
		t.Fatalf("transfers %d, livekit updates %v", parts.transfers, roles)
	}
}

func TestRoleChangeSurvivesLiveKitOutage(t *testing.T) {
	svc := NewService(&fakeParts{}, &fakeMeetings{}, fakeRoom{err: errors.New("down")}, fakeChat{}, time.Millisecond)
	if err := svc.SetRole(context.Background(), principal(access.RoleHost), uuid.New(), access.RoleCohost); err != nil {
		t.Fatalf("committed role change must succeed without LiveKit: %v", err)
	}
}
