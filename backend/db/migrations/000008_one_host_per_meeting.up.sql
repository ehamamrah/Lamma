-- Host transfer demotes, then promotes, in one transaction; this index makes
-- "exactly one host" a database guarantee rather than a convention.
-- Alone in its file: CONCURRENTLY cannot run inside a transaction.
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS participants_one_host
  ON participants (meeting_id) WHERE role = 'host';
