-- Role changes are audited (ADR-023). NOT VALID, then validated by the next
-- migration under a weaker lock, as in 000004/000005.
ALTER TABLE moderation_events
  DROP CONSTRAINT moderation_events_action_check,
  ADD CONSTRAINT moderation_events_action_check CHECK (action IN
    ('admit', 'deny', 'deny_all', 'remove', 'mute', 'lock', 'unlock',
     'waiting_room_on', 'waiting_room_off', 'end',
     'password_set', 'password_cleared',
     'promote', 'demote', 'transfer_host')) NOT VALID;
