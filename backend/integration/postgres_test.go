//go:build integration

// Package integration tests repositories and concurrency-sensitive flows
// against a real PostgreSQL (migrations applied):
//
//	GO_DOCKER_ARGS="--network lamma_data -e LAMMA_TEST_DATABASE_URL=postgres://lamma_app:...@postgres:5432/lamma" \
//	  scripts/go.sh go test -race -tags=integration ./integration/...
package integration

import (
	"context"
	"os"
	"slices"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/ehamamrah/lamma/backend/internal/access"
	"github.com/ehamamrah/lamma/backend/internal/meeting"
	"github.com/ehamamrah/lamma/backend/internal/participant"
	"github.com/ehamamrah/lamma/backend/internal/platform/apperr"
	"github.com/ehamamrah/lamma/backend/internal/platform/postgres"
)

func pool(t *testing.T) *pgxpool.Pool {
	t.Helper()
	url := os.Getenv("LAMMA_TEST_DATABASE_URL")
	if url == "" {
		t.Skip("LAMMA_TEST_DATABASE_URL not set")
	}
	p, err := postgres.Connect(context.Background(), url, 20)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(p.Close)
	return p
}

// plainHasher stands in for argon2: the SQL path is under test, not hashing.
type plainHasher struct{}

func (plainHasher) Hash(_ context.Context, pw string) (string, error) { return "plain:" + pw, nil }
func (plainHasher) Verify(_ context.Context, enc, pw string) (bool, error) {
	return enc == "plain:"+pw, nil
}

type noopRooms struct{}

func (noopRooms) EnsureRoom(context.Context, string) error { return nil }

type signer struct{}

func (signer) Sign(g participant.Grant) (string, time.Time, error) { return "t", time.Now(), nil }

type notifier struct{}

func (notifier) Decided(context.Context, access.Status, ...uuid.UUID) {}
func (notifier) Waiting(context.Context, uuid.UUID, []uuid.UUID)      {}

type env struct {
	tx       *postgres.TxManager
	meetings *meeting.PGStore
	svc      *meeting.Service
	parts    *participant.Service
	seats    *participant.Seats
	store    *participant.PGStore
}

func newEnv(t *testing.T) env {
	tx := postgres.NewTxManager(pool(t))
	ms, ps := meeting.NewPGStore(tx), participant.NewPGStore(tx)
	msvc := meeting.NewService(ms, nil, tx, plainHasher{}, meeting.Config{})
	noLimit := func(context.Context, string) error { return nil }
	svc := participant.NewService(participant.Deps{
		Store: ps, Meetings: msvc, Notifier: notifier{}, Tx: tx, Passwords: plainHasher{},
		PasswordLimit: noLimit, PasswordNetLimit: noLimit,
		PasswordFailures: func(context.Context, string) bool { return false },
	})
	seats := participant.NewSeats(participant.SeatDeps{
		Store: ps, Meetings: msvc, Rooms: noopRooms{}, Signer: signer{}, Tx: tx, LeaseTTL: time.Minute,
	})
	return env{tx: tx, meetings: ms, svc: msvc, parts: svc, seats: seats, store: ps}
}

func (e env) createMeeting(t *testing.T, waitingRoom bool) meeting.Meeting {
	t.Helper()
	code, _ := meeting.NewCode()
	m := meeting.Meeting{ID: uuid.New(), Code: code,
		WaitingRoom: waitingRoom, ExpiresAt: time.Now().Add(time.Hour)}
	if err := e.meetings.Insert(context.Background(), m); err != nil {
		t.Fatal(err)
	}
	return m
}

func (e env) join(t *testing.T, m meeting.Meeting, origin byte) access.Principal {
	t.Helper()
	res, err := e.parts.Join(context.Background(), participant.JoinInput{
		Code: m.Code, DisplayName: "Guest", Origin: []byte{origin},
	})
	if err != nil {
		t.Fatal(err)
	}
	return access.Principal{ParticipantID: res.Participant.ID, MeetingID: m.ID, Code: m.Code,
		Role: access.RoleGuest, Status: res.Participant.Status, MeetingActive: true, ExpiresAt: m.ExpiresAt}
}

// TestMeetingsHaveNoParticipantCap: every admitted guest gets a token, however
// many join at once.
func TestMeetingsHaveNoParticipantCap(t *testing.T) {
	e := newEnv(t)
	const guests = 60
	m := e.createMeeting(t, false)
	if got := e.claimConcurrently(t, m, guests, func(i int) byte { return byte(i) }); got != guests {
		t.Fatalf("granted %d of %d tokens", got, guests)
	}
}

// TestConcurrentClaimsRespectOriginCap is the concurrency guarantee of the
// lease model (PLAN.md §6): parallel token requests from one network never
// exceed the unconnected-per-origin cap, because claims serialise on the
// meeting row.
func TestConcurrentClaimsRespectOriginCap(t *testing.T) {
	e := newEnv(t)
	const guests, perOrigin = 12, 3
	m := e.createMeeting(t, false)
	if got := e.claimConcurrently(t, m, guests, func(int) byte { return 9 }); got != perOrigin {
		t.Fatalf("granted %d unconnected tokens to one origin, want %d", got, perOrigin)
	}
}

// TestSeatClaimsDoNotBlockOtherNetworks: while one network holds its origin
// lock and a host write holds the meeting row, another network's token claim
// still completes: token requests take no meeting-row lock (BA9-1).
func TestSeatClaimsDoNotBlockOtherNetworks(t *testing.T) {
	e := newEnv(t)
	m := e.createMeeting(t, false)
	other := e.join(t, m, 2)
	// Steady state: the room exists. Only the first-ever token writes the row.
	if err := e.svc.MarkRoomCreated(context.Background(), m.ID); err != nil {
		t.Fatal(err)
	}
	hold := make(chan struct{})
	held := make(chan struct{})
	go func() {
		_ = e.tx.InTx(context.Background(), func(ctx context.Context) error {
			if err := e.store.LockOrigin(ctx, m.ID, []byte{1}); err != nil {
				return err
			}
			// What a host's settings UPDATE holds on the meeting row.
			_, err := e.tx.Conn(ctx).Exec(ctx, "SELECT 1 FROM meetings WHERE id = $1 FOR NO KEY UPDATE", m.ID)
			if err != nil {
				return err
			}
			close(held)
			<-hold
			return nil
		})
	}()
	<-held
	defer close(hold)
	ctx, cancel := context.WithTimeout(context.Background(), 500*time.Millisecond)
	defer cancel()
	if _, err := e.seats.IssueToken(ctx, other); err != nil {
		t.Fatalf("claim from another network blocked or failed: %v", err)
	}
}

// claimConcurrently joins n guests (origin chosen per index) and requests
// their tokens in parallel, returning how many were granted.
func (e env) claimConcurrently(t *testing.T, m meeting.Meeting, n int, origin func(int) byte) int32 {
	t.Helper()
	principals := make([]access.Principal, n)
	for i := range principals {
		principals[i] = e.join(t, m, origin(i))
	}
	var granted atomic.Int32
	var wg sync.WaitGroup
	for _, pr := range principals {
		wg.Go(func() {
			if _, err := e.seats.IssueToken(context.Background(), pr); err == nil {
				granted.Add(1)
			}
		})
	}
	wg.Wait()
	return granted.Load()
}

func TestWaitingRoomCapPerOrigin(t *testing.T) {
	e := newEnv(t)
	m := e.createMeeting(t, true)
	for range 3 {
		e.join(t, m, 7)
	}
	_, err := e.parts.Join(context.Background(), participant.JoinInput{Code: m.Code, DisplayName: "x", Origin: []byte{7}})
	if err == nil {
		t.Fatal("fourth waiter from one origin must be rejected")
	}
	e.join(t, m, 8) // other origins still welcome
}

func TestTransitionIsGuardedAndAudited(t *testing.T) {
	e := newEnv(t)
	m := e.createMeeting(t, true)
	host, err := e.parts.RegisterHost(context.Background(), m.ID, "Host", []byte{1})
	if err != nil {
		t.Fatal(err)
	}
	guest := e.join(t, m, 2)
	ctx := context.Background()
	if err := e.parts.Admit(ctx, m.ID, host.ParticipantID, guest.ParticipantID); err != nil {
		t.Fatal(err)
	}
	if err := e.parts.Admit(ctx, m.ID, host.ParticipantID, guest.ParticipantID); err == nil {
		t.Fatal("admitting a non-waiting participant must fail")
	}
	other := e.createMeeting(t, true)
	if err := e.parts.Admit(ctx, other.ID, host.ParticipantID, guest.ParticipantID); err == nil {
		t.Fatal("cross-meeting target must not be found (IDOR)")
	}
}

// TestReconcilerClaimsAreDisjoint checks SKIP LOCKED claiming across replicas.
func TestReconcilerClaimsAreDisjoint(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	for range 20 {
		m := e.createMeeting(t, false)
		if _, err := e.meetings.End(ctx, m.ID, nil); err != nil {
			t.Fatal(err)
		}
	}
	var mu sync.Mutex
	seen := map[uuid.UUID]int{}
	var wg sync.WaitGroup
	for range 4 {
		wg.Go(func() {
			ids, err := e.meetings.ClaimRoomsToClose(ctx)
			if err != nil {
				t.Error(err)
			}
			mu.Lock()
			defer mu.Unlock()
			for _, id := range ids {
				seen[id]++
			}
		})
	}
	wg.Wait()
	for id, n := range seen {
		if n > 1 {
			t.Fatalf("meeting %s claimed %d times", id, n)
		}
	}
}

func TestExpiredMeetingsAreInvisible(t *testing.T) {
	e := newEnv(t)
	m := e.createMeeting(t, false)
	_, err := e.tx.Conn(context.Background()).Exec(context.Background(),
		"UPDATE meetings SET expires_at = now() - interval '1 second' WHERE id = $1", m.ID)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := e.svc.Lookup(context.Background(), m.Code); err == nil {
		t.Fatal("expired meeting must look like an unknown one before the worker runs")
	}
}

// TestPasswordChangesAreAuditedAndReprompt covers the real SQL for host
// password changes: the new audit actions pass the CHECK constraint,
// password_changed_at is stamped, removal clears the hash, and a guest who
// left before a change is asked again on return (ADR-020).
func TestPasswordChangesAreAuditedAndReprompt(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	m := e.createMeeting(t, false)
	guest := e.join(t, m, 5)
	if err := e.parts.Leave(ctx, guest); err != nil {
		t.Fatal(err)
	}
	pw := "brand-new-password"
	got, err := e.svc.UpdateSettings(ctx, m.ID, guest.ParticipantID, meeting.Settings{Password: &pw}, nil)
	if err != nil || got.PasswordHash != "plain:"+pw || got.PasswordChangedAt.IsZero() {
		t.Fatalf("set: %v / %+v", err, got)
	}
	_, err = e.parts.Join(ctx, participant.JoinInput{Code: m.Code, Session: &guest, Origin: []byte{5}})
	if e, _ := apperr.As(err); e == nil || e.Code != "password_required" {
		t.Fatalf("returning guest not asked for the new password: %v", err)
	}
	res, err := e.parts.Join(ctx, participant.JoinInput{Code: m.Code, Session: &guest, Origin: []byte{5}, Password: pw})
	if err != nil || res.Participant.Status != access.StatusAdmitted {
		t.Fatalf("returning guest with the new password: %v / %v", err, res.Participant.Status)
	}
	none := ""
	if got, err = e.svc.UpdateSettings(ctx, m.ID, guest.ParticipantID, meeting.Settings{Password: &none}, nil); err != nil || got.RequiresPassword() {
		t.Fatalf("remove: %v / %+v", err, got)
	}
	var actions []string
	rows, err := e.tx.Conn(ctx).Query(ctx, "SELECT action FROM moderation_events WHERE meeting_id = $1 ORDER BY id", m.ID)
	if err != nil {
		t.Fatal(err)
	}
	for rows.Next() {
		var a string
		_ = rows.Scan(&a)
		actions = append(actions, a)
	}
	if !slices.Contains(actions, "password_set") || !slices.Contains(actions, "password_cleared") {
		t.Fatalf("audit actions = %v", actions)
	}
}

// SP10-1/SP10-2 on real SQL: the attack flag holds until the next password
// change, and a new password sends disconnected guests back to "left".
func TestAttackFlagAndReverify(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	m := e.createMeeting(t, false)
	away := e.join(t, m, 6) // admitted, never connected (closed tab)
	if err := e.svc.MarkPasswordAttacked(ctx, m.ID); err != nil {
		t.Fatal(err)
	}
	state := func() meeting.EntryState {
		var st meeting.EntryState
		err := e.tx.InTx(ctx, func(ctx context.Context) error {
			var err error
			st, err = e.svc.LockForEntry(ctx, m.ID)
			return err
		})
		if err != nil {
			t.Fatal(err)
		}
		return st
	}
	if !state().UnderAttack {
		t.Fatal("flag not visible under the entry lock")
	}
	pw := "rotated-password"
	reverify := func(ctx context.Context) error { _, err := e.parts.RequireReverify(ctx, m.ID); return err }
	if _, err := e.svc.UpdateSettings(ctx, m.ID, away.ParticipantID, meeting.Settings{Password: &pw}, reverify); err != nil {
		t.Fatal(err)
	}
	if st := state(); st.UnderAttack || st.PasswordHash != "plain:"+pw {
		t.Fatalf("after change: %+v", st)
	}
	_, err := e.parts.Join(ctx, participant.JoinInput{Code: m.Code, Session: &away, Origin: []byte{6}})
	if ae, _ := apperr.As(err); ae == nil || ae.Code != "password_required" {
		t.Fatalf("disconnected guest kept access after the change: %v", err)
	}
}

// TestHostTransferKeepsOneHost checks the demote-then-promote order against
// the one-host unique index, and that role changes are guarded and audited.
func TestHostTransferKeepsOneHost(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	m := e.createMeeting(t, false)
	host, err := e.parts.RegisterHost(ctx, m.ID, "Host", []byte{1})
	if err != nil {
		t.Fatal(err)
	}
	guest := e.join(t, m, 2)
	if _, err := e.parts.SetRole(ctx, m.ID, host.ParticipantID, guest.ParticipantID, access.RoleCohost); err != nil {
		t.Fatal(err)
	}
	if _, err := e.parts.SetRole(ctx, m.ID, host.ParticipantID, guest.ParticipantID, access.RoleCohost); err == nil {
		t.Fatal("promoting a co-host again must fail")
	}
	if _, err := e.parts.TransferHost(ctx, m.ID, host.ParticipantID, guest.ParticipantID); err != nil {
		t.Fatal(err)
	}
	if _, err := e.parts.TransferHost(ctx, m.ID, host.ParticipantID, guest.ParticipantID); err == nil {
		t.Fatal("the old host can no longer hand over")
	}
	ids, err := e.store.ModeratorIDs(ctx, m.ID)
	if err != nil || len(ids) != 2 {
		t.Fatalf("moderators = %v, %v", ids, err)
	}
	if role, _ := e.parts.RoleOf(ctx, m.ID, guest.ParticipantID); role != access.RoleHost {
		t.Fatalf("new host role = %s", role)
	}
	other := e.createMeeting(t, false)
	if _, err := e.parts.SetRole(ctx, other.ID, guest.ParticipantID, host.ParticipantID, access.RoleGuest); err == nil {
		t.Fatal("cross-meeting role change must not match (IDOR)")
	}
}
