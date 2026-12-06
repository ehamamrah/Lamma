-- Runs as the owner (lamma_app cannot DELETE audit rows).
DELETE FROM moderation_events WHERE action IN ('password_set', 'password_cleared');
ALTER TABLE moderation_events
  DROP CONSTRAINT moderation_events_action_check,
  ADD CONSTRAINT moderation_events_action_check CHECK (action IN
    ('admit', 'deny', 'deny_all', 'remove', 'mute', 'lock', 'unlock',
                 'waiting_room_on', 'waiting_room_off', 'end'));
ALTER TABLE meetings DROP COLUMN password_changed_at;
