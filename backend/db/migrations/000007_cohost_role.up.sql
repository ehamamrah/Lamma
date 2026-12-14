-- Co-hosts (ADR-023): moderate alongside the host, cannot end the meeting or
-- change roles. Alone in its file: the new value is usable once committed.
ALTER TYPE participant_role ADD VALUE IF NOT EXISTS 'cohost';
