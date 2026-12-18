-- Goes up when the user disconnects an assistant, so a browser that remembers
-- approving it asks again instead of quietly reconnecting it.
ALTER TABLE users ADD COLUMN consent_version INTEGER NOT NULL DEFAULT 0;
