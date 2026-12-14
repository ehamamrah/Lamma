-- name: LockOrigin :exec
-- Serialises seat claims of one network in one meeting only, so the
-- per-origin cap holds without callers on other networks waiting.
SELECT pg_advisory_xact_lock(hashtextextended(
  sqlc.arg(meeting_id)::uuid::text || encode(sqlc.arg(origin)::bytea, 'hex'), 0));

-- name: InsertParticipant :one
INSERT INTO participants (id, meeting_id, display_name, role, status, origin_hash, session_hash)
VALUES ($1, $2, $3, $4, $5, $6, $7)
RETURNING *;

-- name: GetParticipant :one
SELECT * FROM participants WHERE id = $1 AND meeting_id = $2;

-- name: ParticipantExists :one
SELECT EXISTS (SELECT 1 FROM participants WHERE id = $1 AND meeting_id = $2) AS found;

-- name: ListModeratorIDs :many
-- Host and co-hosts: they are told when someone starts waiting.
SELECT id FROM participants
WHERE meeting_id = $1 AND role IN ('host', 'cohost') AND status = 'admitted'
ORDER BY role, id
LIMIT 20;

-- name: CountCohosts :one
SELECT count(*) FROM participants
WHERE meeting_id = $1 AND role = 'cohost' AND status = 'admitted';

-- name: SetGuestRole :one
-- Promote a guest to co-host or demote a co-host to guest. Never touches the
-- host, and only admitted participants can hold a role.
UPDATE participants SET role = sqlc.arg(role)
WHERE id = $1 AND meeting_id = $2 AND status = 'admitted'
  AND role IN ('guest', 'cohost') AND role <> sqlc.arg(role)
RETURNING *;

-- name: DemoteHost :execrows
-- First half of a host transfer (same transaction as PromoteToHost): the
-- unique index participants_one_host allows the promotion only after this.
UPDATE participants SET role = 'cohost'
WHERE id = $1 AND meeting_id = $2 AND role = 'host';

-- name: PromoteToHost :one
UPDATE participants SET role = 'host'
WHERE id = $1 AND meeting_id = $2 AND status = 'admitted' AND role IN ('guest', 'cohost')
RETURNING *;

-- name: RemoveGuest :one
-- Single statement: guarded on role and status, returns the previous status.
-- Only the host may remove a co-host; nobody can remove the host.
WITH prev AS (
  SELECT t.id, t.status FROM participants t
  WHERE t.id = sqlc.arg(id) AND t.meeting_id = sqlc.arg(meeting_id)
    AND (t.role = 'guest' OR (t.role = 'cohost' AND sqlc.arg(allow_cohost)::bool))
    AND t.status IN ('admitted', 'waiting', 'left')
  FOR UPDATE
)
UPDATE participants SET status = 'removed', status_at = now()
FROM prev WHERE participants.id = prev.id
RETURNING prev.status AS previous_status;

-- name: SetParticipantStatus :one
UPDATE participants SET status = sqlc.arg(status), status_at = now()
WHERE id = $1 AND meeting_id = $2 AND status::text = ANY (sqlc.arg(from_statuses)::text[])
RETURNING *;

-- name: CountFreshWaiting :one
SELECT count(*) FILTER (WHERE origin_hash = sqlc.arg(origin_hash)) AS by_origin,
       count(*) AS total
FROM participants
WHERE meeting_id = $1 AND status = 'waiting' AND status_at > now() - interval '10 minutes';

-- name: ListFreshWaiting :many
SELECT * FROM participants
WHERE meeting_id = $1 AND status = 'waiting' AND status_at > now() - interval '10 minutes'
ORDER BY status_at
LIMIT 100;

-- name: DenyAllWaiting :many
UPDATE participants SET status = 'denied', status_at = now()
WHERE meeting_id = $1 AND status = 'waiting'
RETURNING id;

-- name: CountUnconnectedByOrigin :one
-- Admitted guests from one network holding a live lease without having
-- connected yet. Hosts are exempt (PLAN.md §6 Seats).
SELECT count(*) FROM participants
WHERE meeting_id = $1 AND id <> sqlc.arg(exclude_id) AND role = 'guest'
  AND status = 'admitted' AND NOT in_room AND lease_until > now()
  AND origin_hash = sqlc.arg(origin_hash);

-- name: ClaimLease :one
-- lease_count counts leases taken without connecting inside a sliding window:
-- it restarts once the previous lease is long expired, so it can never lock a
-- participant out for the meeting's lifetime (review SP4-1).
UPDATE participants
SET lease_count = CASE
      WHEN in_room THEN 0
      WHEN lease_until IS NULL OR lease_until < now() - interval '10 minutes' THEN 1
      ELSE lease_count + 1
    END,
    lease_until = now() + sqlc.arg(ttl)::interval
WHERE id = $1 AND status = 'admitted'
RETURNING lease_count, in_room;

-- name: ReleaseLease :exec
UPDATE participants SET lease_until = now() WHERE id = $1;

-- name: AnyoneInRoom :one
SELECT EXISTS (SELECT 1 FROM participants WHERE meeting_id = $1 AND in_room) AS in_room;

-- name: MarkJoined :one
-- Webhook participant_joined: always record presence (a fact), ordered by event
-- time, and only for the room the participant belongs to.
UPDATE participants
SET in_room = true, in_room_at = sqlc.arg(event_at), livekit_sid = sqlc.arg(sid), lease_count = 0
WHERE id = $1 AND meeting_id = sqlc.arg(meeting_id)
  AND (in_room_at IS NULL OR in_room_at <= sqlc.arg(event_at))
RETURNING status;

-- name: MarkLeft :execrows
UPDATE participants SET in_room = false, in_room_at = sqlc.arg(event_at)
WHERE id = $1 AND livekit_sid = sqlc.arg(sid)
  AND (in_room_at IS NULL OR in_room_at <= sqlc.arg(event_at));

-- name: MarkRoomEmpty :exec
UPDATE participants SET in_room = false WHERE meeting_id = $1 AND in_room;

-- name: MarkNotInRoom :exec
UPDATE participants SET in_room = false WHERE id = $1;

-- name: ClaimIntruders :many
UPDATE participants SET reconcile_after = now() + interval '1 minute'
WHERE id IN (
  SELECT id FROM participants
  WHERE in_room AND status <> 'admitted'
    AND (reconcile_after IS NULL OR reconcile_after < now())
  LIMIT 50
  FOR UPDATE SKIP LOCKED
)
RETURNING id, meeting_id;

-- name: FilterAdmitted :many
-- Of the identities LiveKit reports as connected, which are admitted? Bounded
-- by who is actually connected, unlike listing every admitted row.
SELECT id FROM participants
WHERE meeting_id = $1 AND status = 'admitted' AND id = ANY (sqlc.arg(candidates)::uuid[]);

-- name: CountInRoom :one
SELECT count(*) FROM participants WHERE in_room;

-- name: InsertParticipantEvent :exec
INSERT INTO moderation_events (meeting_id, actor_id, action, target_id)
VALUES ($1, $2, $3, $4);

-- name: ClearGhosts :execrows
-- One statement, so a reconnect between "list" and "clear" cannot be lost.
-- Grace period: a participant_joined arriving during a sweep is not a ghost.
UPDATE participants SET in_room = false
WHERE meeting_id = sqlc.arg(meeting_id) AND in_room
  AND in_room_at < now() - interval '1 minute'
  AND id <> ALL(coalesce(sqlc.arg(live)::uuid[], '{}'));

-- name: RequireReverify :many
-- After a password change, guests not connected right now (admitted with a
-- closed tab, or waiting) must give the new password to come back
-- (review SP10-2). Connected guests stay; the host can remove them.
UPDATE participants SET status = 'left', status_at = clock_timestamp()
WHERE meeting_id = $1 AND role = 'guest' AND status IN ('admitted', 'waiting') AND NOT in_room
RETURNING id;
