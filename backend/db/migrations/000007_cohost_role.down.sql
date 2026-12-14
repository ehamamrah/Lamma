-- Postgres cannot drop an enum value; demote co-hosts so nothing uses it.
UPDATE participants SET role = 'guest' WHERE role = 'cohost';
