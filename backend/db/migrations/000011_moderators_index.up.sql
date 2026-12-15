-- The host and co-hosts are looked up on every knock at the waiting room.
-- Without this, the query reads every admitted participant of the meeting.
-- Alone in its file: CONCURRENTLY cannot run inside a transaction.
CREATE INDEX CONCURRENTLY IF NOT EXISTS participants_moderators
  ON participants (meeting_id) WHERE role IN ('host', 'cohost');
