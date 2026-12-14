package participant

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/ehamamrah/lamma/backend/internal/access"
	"github.com/ehamamrah/lamma/backend/internal/meeting"
	"github.com/ehamamrah/lamma/backend/internal/platform/apperr"
)

type harness struct {
	svc         *Service
	seats       *Seats
	store       *memStore
	meetings    *fakeMeetings
	notifier    *fakeNotifier
	passwords   *fakePasswords
	limitErr    error
	limitHits   int
	netHits     int
	failures    int
	underAttack bool
}

func newHarness(m meeting.Meeting, lock MeetingLock) *harness {
	h := &harness{store: newMemStore(), meetings: &fakeMeetings{m: m, entry: lock},
		notifier: &fakeNotifier{}, passwords: &fakePasswords{}}
	h.svc = NewService(Deps{
		Store: h.store, Meetings: h.meetings, Notifier: h.notifier, Passwords: h.passwords, Tx: inlineTx{},
		PasswordLimit:    func(context.Context, string) error { h.limitHits++; return h.limitErr },
		PasswordNetLimit: func(context.Context, string) error { h.netHits++; return nil },
		PasswordFailures: func(context.Context, string) bool { h.failures++; return h.underAttack },
	})
	h.seats = h.newSeats(fakeRooms{})
	return h
}

func (h *harness) newSeats(rooms Rooms) *Seats {
	return NewSeats(SeatDeps{Store: h.store, Meetings: h.meetings, Rooms: rooms, Signer: fakeSigner{},
		Tx: inlineTx{}, LeaseTTL: time.Minute})
}

func testMeeting() meeting.Meeting {
	return meeting.Meeting{ID: uuid.New(), Code: "abcd-efgh-jkmn", ExpiresAt: time.Now().Add(time.Hour)}
}

func codeOf(err error) string {
	if e, ok := apperr.As(err); ok {
		return e.Code
	}
	return ""
}

func TestJoinNew(t *testing.T) {
	locked := testMeeting()
	locked.Locked = true
	tests := []struct {
		name       string
		m          meeting.Meeting
		lock       MeetingLock
		in         JoinInput
		wantStatus access.Status
		wantCode   string
	}{
		{"admitted when no waiting room", testMeeting(), MeetingLock{}, JoinInput{DisplayName: "G"}, access.StatusAdmitted, ""},
		{"waiting when waiting room on", testMeeting(), MeetingLock{WaitingRoom: true}, JoinInput{DisplayName: "G"}, access.StatusWaiting, ""},
		{"locked meeting", locked, MeetingLock{Locked: true}, JoinInput{DisplayName: "G"}, "", "meeting_locked"},
		{"lock applied concurrently is respected", testMeeting(), MeetingLock{Locked: true}, JoinInput{DisplayName: "G"}, "", "meeting_locked"},
		{"invalid name", testMeeting(), MeetingLock{}, JoinInput{DisplayName: "‮"}, "", "invalid_display_name"},
		{"unknown code", testMeeting(), MeetingLock{}, JoinInput{DisplayName: "G", Code: "zzzz-zzzz-zzzz"}, "", "not_found"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			h := newHarness(tt.m, tt.lock)
			if tt.in.Code == "" {
				tt.in.Code = tt.m.Code
			}
			res, err := h.svc.Join(context.Background(), tt.in)
			if codeOf(err) != tt.wantCode || (err == nil && res.Participant.Status != tt.wantStatus) {
				t.Fatalf("got %v / %+v", err, res.Participant)
			}
			if err == nil && (res.Token == "" || res.Participant.Role != access.RoleGuest) {
				t.Fatal("new joins must get a guest session token")
			}
		})
	}
}

func TestJoinNotifiesHostOnlyForWaiting(t *testing.T) {
	h := newHarness(testMeeting(), MeetingLock{WaitingRoom: true})
	_, _ = h.svc.Join(context.Background(), JoinInput{Code: "abcd-efgh-jkmn", DisplayName: "G"})
	if h.notifier.waiting != 1 {
		t.Fatalf("host notifications = %d, want 1", h.notifier.waiting)
	}
}

func TestWaitingRoomCap(t *testing.T) {
	h := newHarness(testMeeting(), MeetingLock{WaitingRoom: true})
	for range maxWaitingPerOrigin {
		if _, err := h.svc.Join(context.Background(), JoinInput{Code: "abcd-efgh-jkmn", DisplayName: "G"}); err != nil {
			t.Fatal(err)
		}
	}
	_, err := h.svc.Join(context.Background(), JoinInput{Code: "abcd-efgh-jkmn", DisplayName: "G"})
	if codeOf(err) != "waiting_room_full" {
		t.Fatalf("got %v, want waiting_room_full", err)
	}
}

func TestPasswordCheck(t *testing.T) {
	m := testMeeting()
	m.PasswordHash = "hash:right-pass"
	tests := []struct {
		name          string
		password      string
		limitErr      error
		wantCode      string
		wantVerifies  int
		wantLimitHits int
	}{
		{"missing password does not consume budget", "", nil, "password_required", 0, 0},
		{"oversized password spends no budget", strings.Repeat("p", 65), nil, "invalid_password", 0, 0},
		{"wrong password", "wrong-pass", nil, "invalid_password", 1, 1},
		{"right password", "right-pass", nil, "", 1, 1},
		{"limit checked before argon2", "right-pass", apperr.ErrRateLimited, "rate_limited", 0, 1},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			h := newHarness(m, MeetingLock{PasswordHash: m.PasswordHash})
			h.limitErr = tt.limitErr
			_, err := h.svc.Join(context.Background(), JoinInput{Code: m.Code, DisplayName: "G", Password: tt.password})
			if codeOf(err) != tt.wantCode || h.passwords.calls != tt.wantVerifies || h.limitHits != tt.wantLimitHits {
				t.Fatalf("err=%v verifies=%d limits=%d", err, h.passwords.calls, h.limitHits)
			}
			if h.netHits != h.passwords.calls {
				t.Fatalf("network budget charged %d times for %d argon2 runs", h.netHits, h.passwords.calls)
			}
			if wantFail := tt.wantCode == "invalid_password" && tt.wantVerifies == 1; (h.failures == 1) != wantFail {
				t.Fatalf("failures recorded = %d", h.failures)
			}
		})
	}
}

// SP9-1/SP10-1: while a meeting is flagged under attack (in Postgres, until
// the host changes the password), even the right password goes to the
// waiting room, so a guessed password admits no one.
func TestPasswordUnderAttackForcesWaitingRoom(t *testing.T) {
	m := testMeeting()
	m.PasswordHash = "hash:right-pass"
	h := newHarness(m, MeetingLock{PasswordHash: m.PasswordHash, UnderAttack: true})
	res, err := h.svc.Join(context.Background(), JoinInput{Code: m.Code, DisplayName: "G", Password: "right-pass"})
	if err != nil || res.Participant.Status != access.StatusWaiting || h.notifier.waiting != 1 {
		t.Fatalf("got %v / %v, host notified %d", err, res.Participant.Status, h.notifier.waiting)
	}
}

// The flag is raised only when a wrong password finds the budget spent.
func TestSpentBudgetFlagsTheMeeting(t *testing.T) {
	m := testMeeting()
	m.PasswordHash = "hash:right-pass"
	for _, spent := range []bool{false, true} {
		h := newHarness(m, MeetingLock{PasswordHash: m.PasswordHash})
		h.underAttack = spent
		_, _ = h.svc.Join(context.Background(), JoinInput{Code: m.Code, DisplayName: "G", Password: "wrong-pass"})
		_, _ = h.svc.Join(context.Background(), JoinInput{Code: m.Code, DisplayName: "G", Password: "right-pass"})
		if want := map[bool]int{false: 0, true: 1}[spent]; h.meetings.attacked != want {
			t.Fatalf("budget spent=%v: flagged %d times, want %d", spent, h.meetings.attacked, want)
		}
	}
}

// SP10-3: verified waiters get a larger per-origin queue than anonymous ones.
func TestVerifiedWaitersHaveLargerOriginCap(t *testing.T) {
	m := testMeeting()
	m.PasswordHash = "hash:right-pass"
	h := newHarness(m, MeetingLock{PasswordHash: m.PasswordHash, UnderAttack: true})
	for i := range maxWaitingPerOrigin + 1 {
		_, err := h.svc.Join(context.Background(), JoinInput{Code: m.Code, DisplayName: "G", Password: "right-pass"})
		if err != nil {
			t.Fatalf("verified waiter %d refused: %v", i+1, err)
		}
	}
}

func TestRequireReverifyNotifiesWaiters(t *testing.T) {
	m := testMeeting()
	h := newHarness(m, MeetingLock{})
	ctx := context.Background()
	waiting, _ := h.store.Insert(ctx, NewParticipant{MeetingID: m.ID, Role: access.RoleGuest, Status: access.StatusWaiting})
	away, _ := h.store.Insert(ctx, NewParticipant{MeetingID: m.ID, Role: access.RoleGuest, Status: access.StatusAdmitted})
	ids, err := h.svc.RequireReverify(ctx, m.ID)
	if err != nil {
		t.Fatal(err)
	}
	h.svc.NotifyLeft(ctx, ids)
	if h.store.byID[away.ID].Status != access.StatusLeft || h.notifier.decided[waiting.ID] != access.StatusLeft {
		t.Fatalf("statuses: away=%v, waiting decision=%v", h.store.byID[away.ID].Status, h.notifier.decided[waiting.ID])
	}
}

// ADR-020: a join checked against one password cannot commit under another.
func TestPasswordChangedDuringJoin(t *testing.T) {
	m := testMeeting()
	m.PasswordHash = "hash:old-password"
	for name, lock := range map[string]MeetingLock{
		"changed": {PasswordHash: "hash:new-password"},
		"removed": {},
	} {
		t.Run(name, func(t *testing.T) {
			h := newHarness(m, lock)
			_, err := h.svc.Join(context.Background(), JoinInput{Code: m.Code, DisplayName: "G", Password: "old-password"})
			if codeOf(err) != "password_changed" {
				t.Fatalf("got %v, want password_changed", err)
			}
		})
	}
	t.Run("set", func(t *testing.T) {
		h := newHarness(testMeeting(), MeetingLock{PasswordHash: "hash:new-password"})
		_, err := h.svc.Join(context.Background(), JoinInput{Code: "abcd-efgh-jkmn", DisplayName: "G"})
		if codeOf(err) != "password_changed" {
			t.Fatalf("got %v, want password_changed", err)
		}
	})
}

// A guest who left must give the password again only if the host set or
// changed it after they first entered; admitted guests are never asked.
func TestReentryAfterPasswordChange(t *testing.T) {
	tests := []struct {
		name     string
		status   access.Status
		changed  time.Duration // password change relative to the guest's entry
		password string
		want     access.Status
		wantCode string
	}{
		{"changed after entry: asked again", access.StatusLeft, time.Minute, "", "", "password_required"},
		{"changed after entry: wrong", access.StatusLeft, time.Minute, "nope-nope-nope", "", "invalid_password"},
		{"changed after entry: right", access.StatusLeft, time.Minute, "new-password", access.StatusAdmitted, ""},
		{"set before entry: not asked", access.StatusLeft, -time.Minute, "", access.StatusAdmitted, ""},
		{"admitted guest stays", access.StatusAdmitted, time.Minute, "", access.StatusAdmitted, ""},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			m := testMeeting()
			m.PasswordHash = "hash:new-password"
			h := newHarness(m, MeetingLock{PasswordHash: m.PasswordHash})
			p, _ := h.store.Insert(context.Background(), NewParticipant{MeetingID: m.ID, Role: access.RoleGuest, Status: tt.status})
			h.meetings.m.PasswordChangedAt = h.store.byID[p.ID].CreatedAt.Add(tt.changed)
			pr := principalFor(p, m)
			res, err := h.svc.Join(context.Background(), JoinInput{Code: m.Code, Session: &pr, Password: tt.password})
			if codeOf(err) != tt.wantCode || (err == nil && res.Participant.Status != tt.want) {
				t.Fatalf("got %v / %v", err, res.Participant.Status)
			}
		})
	}
}

func principalFor(p Participant, m meeting.Meeting) access.Principal {
	return access.Principal{ParticipantID: p.ID, MeetingID: m.ID, Code: m.Code, Role: p.Role, Status: p.Status,
		MeetingActive: true, ExpiresAt: m.ExpiresAt}
}

func TestResume(t *testing.T) {
	tests := []struct {
		name     string
		role     access.Role
		status   access.Status
		lock     MeetingLock
		want     access.Status
		wantCode string
	}{
		{"admitted stays admitted", access.RoleGuest, access.StatusAdmitted, MeetingLock{Locked: true}, access.StatusAdmitted, ""},
		{"host always resumes", access.RoleHost, access.StatusAdmitted, MeetingLock{Locked: true}, access.StatusAdmitted, ""},
		{"removed cannot rejoin", access.RoleGuest, access.StatusRemoved, MeetingLock{}, "", "removed"},
		{"denied cannot rejoin", access.RoleGuest, access.StatusDenied, MeetingLock{}, "", "denied"},
		{"left guest re-evaluated: locked", access.RoleGuest, access.StatusLeft, MeetingLock{Locked: true}, "", "meeting_locked"},
		{"left guest re-evaluated: waiting room", access.RoleGuest, access.StatusLeft, MeetingLock{WaitingRoom: true}, access.StatusWaiting, ""},
		{"left guest re-admitted", access.RoleGuest, access.StatusLeft, MeetingLock{}, access.StatusAdmitted, ""},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			m := testMeeting()
			h := newHarness(m, tt.lock)
			p, _ := h.store.Insert(context.Background(), NewParticipant{MeetingID: m.ID, Role: tt.role, Status: tt.status})
			pr := principalFor(p, m)
			res, err := h.svc.Join(context.Background(), JoinInput{Code: m.Code, Session: &pr})
			if codeOf(err) != tt.wantCode || (err == nil && res.Participant.Status != tt.want) {
				t.Fatalf("got %v / %v", err, res.Participant.Status)
			}
			if err == nil && res.Token != "" {
				t.Fatal("resume must not mint a new session")
			}
		})
	}
}

func TestIssueToken(t *testing.T) {
	tests := []struct {
		name     string
		role     access.Role
		pending  int64
		wantCode string
	}{
		{"guest", access.RoleGuest, 0, ""},
		{"too many unconnected from origin", access.RoleGuest, maxUnconnectedPerOrigin, "too_many_pending"},
		{"host exempt from origin cap", access.RoleHost, maxUnconnectedPerOrigin, ""},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			m := testMeeting()
			h := newHarness(m, MeetingLock{})
			h.store.pending = tt.pending
			p, _ := h.store.Insert(context.Background(), NewParticipant{MeetingID: m.ID, Role: tt.role, Status: access.StatusAdmitted})
			grant, err := h.seats.IssueToken(context.Background(), principalFor(p, m))
			if codeOf(err) != tt.wantCode || (err == nil && grant.Token == "") {
				t.Fatalf("got %v", err)
			}
			if err == nil && !h.meetings.roomMarked {
				t.Fatal("room must be ensured and recorded")
			}
		})
	}
}

func TestLeaseSquattingIsBounded(t *testing.T) {
	m := testMeeting()
	h := newHarness(m, MeetingLock{})
	p, _ := h.store.Insert(context.Background(), NewParticipant{MeetingID: m.ID, Role: access.RoleGuest, Status: access.StatusAdmitted})
	var err error
	for range maxLeasesWithoutConnecting + 1 {
		_, err = h.seats.IssueToken(context.Background(), principalFor(p, m))
	}
	if codeOf(err) != "too_many_pending" {
		t.Fatalf("renewing leases without connecting must be capped, got %v", err)
	}
}

func TestIssueTokenLiveKitDown(t *testing.T) {
	m := testMeeting()
	h := newHarness(m, MeetingLock{})
	seats := h.newSeats(fakeRooms{err: errors.New("connection refused")})
	p, _ := h.store.Insert(context.Background(), NewParticipant{MeetingID: m.ID, Role: access.RoleGuest, Status: access.StatusAdmitted})
	for range 5 {
		_, err := seats.IssueToken(context.Background(), principalFor(p, m))
		if appErr, _ := apperr.As(err); appErr == nil || appErr.Code != "livekit_unavailable" || appErr.RetryAfter == 0 {
			t.Fatalf("want livekit_unavailable with Retry-After, got %v", err)
		}
	}
	if h.store.leases[p.ID] != 0 {
		t.Fatal("a LiveKit outage must not consume lease attempts (review SP4-1)")
	}
}

func TestModerationStateChanges(t *testing.T) {
	m := testMeeting()
	h := newHarness(m, MeetingLock{})
	ctx := context.Background()
	host, _ := h.store.Insert(ctx, NewParticipant{MeetingID: m.ID, Role: access.RoleHost, Status: access.StatusAdmitted})
	waiter, _ := h.store.Insert(ctx, NewParticipant{MeetingID: m.ID, Role: access.RoleGuest, Status: access.StatusWaiting})

	if err := h.svc.Admit(ctx, m.ID, host.ID, waiter.ID); err != nil {
		t.Fatal(err)
	}
	if h.notifier.decided[waiter.ID] != access.StatusAdmitted {
		t.Fatal("admitted participant must be notified")
	}
	if err := h.svc.Admit(ctx, m.ID, host.ID, waiter.ID); codeOf(err) != "not_waiting" {
		t.Fatalf("admitting twice: got %v", err)
	}
	if err := h.svc.Remove(ctx, m.ID, host.ID, host.ID, true); codeOf(err) != "cannot_remove_host" {
		t.Fatalf("removing host: got %v", err)
	}
	if err := h.svc.Remove(ctx, m.ID, host.ID, waiter.ID, false); err != nil {
		t.Fatal(err)
	}
	if got := h.store.audits; len(got) != 2 || got[0] != "admit" || got[1] != "remove" {
		t.Fatalf("audit trail = %v", got)
	}
}

func TestHostNeverLockedOutByLeases(t *testing.T) {
	m := testMeeting()
	h := newHarness(m, MeetingLock{})
	p, _ := h.store.Insert(context.Background(), NewParticipant{MeetingID: m.ID, Role: access.RoleHost, Status: access.StatusAdmitted})
	for i := range 10 {
		if _, err := h.seats.IssueToken(context.Background(), principalFor(p, m)); err != nil {
			t.Fatalf("host token %d rejected: %v", i, err)
		}
	}
}

func TestRolesAndHostTransfer(t *testing.T) {
	m := testMeeting()
	h := newHarness(m, MeetingLock{})
	ctx := context.Background()
	add := func(role access.Role, st access.Status) Participant {
		p, _ := h.store.Insert(ctx, NewParticipant{MeetingID: m.ID, Role: role, Status: st})
		return p
	}
	host, guest, waiter := add(access.RoleHost, access.StatusAdmitted),
		add(access.RoleGuest, access.StatusAdmitted), add(access.RoleGuest, access.StatusWaiting)

	if _, err := h.svc.SetRole(ctx, m.ID, host.ID, guest.ID, access.RoleHost); codeOf(err) != "invalid_role" {
		t.Fatalf("SetRole cannot make hosts: got %v", err)
	}
	if _, err := h.svc.SetRole(ctx, m.ID, host.ID, waiter.ID, access.RoleCohost); codeOf(err) != "not_eligible" {
		t.Fatalf("waiting guests cannot be promoted: got %v", err)
	}
	if _, err := h.svc.SetRole(ctx, m.ID, host.ID, guest.ID, access.RoleCohost); err != nil {
		t.Fatal(err)
	}
	if err := h.svc.Remove(ctx, m.ID, uuid.New(), guest.ID, false); codeOf(err) != "cannot_remove_cohost" {
		t.Fatalf("co-hosts cannot remove co-hosts: got %v", err)
	}
	if _, err := h.svc.TransferHost(ctx, m.ID, guest.ID, host.ID); codeOf(err) != "not_eligible" {
		t.Fatalf("only the host can hand over: got %v", err)
	}
	if _, err := h.svc.TransferHost(ctx, m.ID, host.ID, guest.ID); err != nil {
		t.Fatal(err)
	}
	if r, _ := h.svc.RoleOf(ctx, m.ID, host.ID); r != access.RoleCohost {
		t.Fatalf("old host should be a co-host, is %s", r)
	}
	if got := h.store.audits; len(got) != 2 || got[0] != "promote" || got[1] != "transfer_host" {
		t.Fatalf("audit trail = %v", got)
	}
}

func TestCohostCap(t *testing.T) {
	m := testMeeting()
	h := newHarness(m, MeetingLock{})
	ctx := context.Background()
	for range maxCohosts {
		p, _ := h.store.Insert(ctx, NewParticipant{MeetingID: m.ID, Role: access.RoleCohost, Status: access.StatusAdmitted})
		_ = p
	}
	g, _ := h.store.Insert(ctx, NewParticipant{MeetingID: m.ID, Role: access.RoleGuest, Status: access.StatusAdmitted})
	if _, err := h.svc.SetRole(ctx, m.ID, uuid.New(), g.ID, access.RoleCohost); codeOf(err) != "too_many_cohosts" {
		t.Fatalf("got %v", err)
	}
}

func TestCohostsKeepTheirPlaceWhenLeaving(t *testing.T) {
	m := testMeeting()
	h := newHarness(m, MeetingLock{})
	p, _ := h.store.Insert(context.Background(), NewParticipant{MeetingID: m.ID, Role: access.RoleCohost, Status: access.StatusAdmitted})
	if err := h.svc.Leave(context.Background(), principalFor(p, m)); err != nil {
		t.Fatal(err)
	}
	if cur, _ := h.store.Get(context.Background(), m.ID, p.ID); cur.Status != access.StatusAdmitted {
		t.Fatalf("co-host status after leave = %s", cur.Status)
	}
}
