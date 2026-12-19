-- One row per sign-in, so signing out ends a session everywhere the cookie
-- was copied to, and a lost device can be shut out.
CREATE TABLE sessions (
	id TEXT PRIMARY KEY,
	user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
	expires_at TEXT NOT NULL,
	created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX sessions_user ON sessions (user_id);

-- How often something happened today, for daily limits (src/core/limits.ts).
CREATE TABLE daily_counts (
	day TEXT NOT NULL,
	name TEXT NOT NULL,
	n INTEGER NOT NULL,
	PRIMARY KEY (day, name)
) WITHOUT ROWID;
