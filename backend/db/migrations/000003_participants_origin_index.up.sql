-- Per-origin seat cap lookups (CountUnconnectedByOrigin) without scanning every
-- admitted guest of a large meeting. Alone in its file: CONCURRENTLY cannot
-- run inside the transaction golang-migrate wraps multi-statement files in.
CREATE INDEX CONCURRENTLY IF NOT EXISTS participants_admitted_origin
  ON participants (meeting_id, origin_hash) WHERE role = 'guest' AND status = 'admitted';
