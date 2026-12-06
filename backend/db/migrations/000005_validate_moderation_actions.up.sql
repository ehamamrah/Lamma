-- Separate from 000004 so the scan holds SHARE UPDATE EXCLUSIVE only:
-- inserts into the audit table keep flowing while existing rows are checked.
ALTER TABLE moderation_events VALIDATE CONSTRAINT moderation_events_action_check;
