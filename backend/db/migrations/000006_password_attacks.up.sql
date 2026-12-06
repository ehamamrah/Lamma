-- Set when a meeting's wrong-password budget is spent; cleared in effect by
-- the next password change (password_changed_at later). While it holds, even
-- correct passwords wait for the host (ADR-020, review SP10-1). Kept in
-- Postgres, not Redis, so it neither decays nor gets evicted.
ALTER TABLE meetings ADD COLUMN password_attacked_at timestamptz;
