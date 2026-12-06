-- Hosts can set, change or remove a meeting password (ADR-020).
-- Nullable column without a default: a catalog-only change, no table rewrite.
ALTER TABLE meetings ADD COLUMN password_changed_at timestamptz;

-- NOT VALID: no scan of the audit table while it is locked. Existing rows
-- are checked by the next migration, which needs only a weaker lock.
ALTER TABLE moderation_events
  DROP CONSTRAINT moderation_events_action_check,
  ADD CONSTRAINT moderation_events_action_check CHECK (action IN
    ('admit', 'deny', 'deny_all', 'remove', 'mute', 'lock', 'unlock',
                 'waiting_room_on', 'waiting_room_off', 'end',
     'password_set', 'password_cleared')) NOT VALID;
