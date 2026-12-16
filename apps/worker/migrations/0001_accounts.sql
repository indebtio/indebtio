-- Creditor accounts and their sign-in credentials.
-- Debts, reminders and the rest arrive in later migrations with their features.

CREATE TABLE users (
	id TEXT PRIMARY KEY,
	display_name TEXT NOT NULL,
	-- ISO 4217, ISO 3166-1 alpha-2, IANA timezone, BCP 47 locale.
	-- NULL until the user sets them (the assistant asks during onboarding).
	home_currency TEXT,
	country TEXT,
	timezone TEXT,
	locale TEXT,
	-- How long closed debts are kept before automatic deletion: 3, 12 or 36.
	retention_months INTEGER NOT NULL DEFAULT 12 CHECK (retention_months IN (3, 12, 36)),
	created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
	updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE credentials (
	id TEXT PRIMARY KEY,
	user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
	type TEXT NOT NULL CHECK (type IN ('passkey', 'google', 'recovery_code')),
	-- passkey: WebAuthn credential ID (base64url); google: OIDC subject;
	-- recovery_code: SHA-256 hash of the normalised code (hex).
	external_id TEXT NOT NULL,
	-- passkey only
	public_key BLOB,
	counter INTEGER,
	transports TEXT,
	label TEXT,
	-- recovery_code only: set when the code has been used.
	used_at TEXT,
	created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
	last_used_at TEXT,
	UNIQUE (type, external_id)
);

CREATE INDEX credentials_user ON credentials (user_id, type);
