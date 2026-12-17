-- Reminders, push notifications and the share page.

-- The debt page token, encrypted (AES-GCM with LINK_KEY), so reminders can
-- include the link. NULL for links issued before this migration.
ALTER TABLE debt_access ADD COLUMN token_cipher TEXT;

-- Set when the other person reports abuse; reminders on the debt pause.
ALTER TABLE debts ADD COLUMN abuse_reported_at TEXT;

-- One active reminder per debt. It fires at time_local in the user's timezone,
-- on first_on and then every repeat_every repeat_unit, until the debt closes
-- or stop_after nudges have fired.
CREATE TABLE reminders (
	id TEXT PRIMARY KEY,
	debt_id TEXT NOT NULL REFERENCES debts (id) ON DELETE CASCADE,
	user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
	-- The message the assistant drafted. {link} becomes the debt page link.
	message TEXT NOT NULL,
	first_on TEXT NOT NULL,
	time_local TEXT NOT NULL DEFAULT '09:00',
	repeat_unit TEXT CHECK (repeat_unit IN ('day', 'month')),
	repeat_every INTEGER CHECK (repeat_every > 0),
	stop_after INTEGER CHECK (stop_after > 0),
	-- How many occurrences have come due (fired or skipped); the next is occurrence + 1.
	occurrence INTEGER NOT NULL DEFAULT 0,
	-- When the next one comes due, in UTC. NULL once it has ended.
	next_at TEXT,
	status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'ended', 'cancelled')),
	created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
	updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE UNIQUE INDEX reminders_active_debt ON reminders (debt_id) WHERE status = 'active';
CREATE INDEX reminders_due ON reminders (next_at) WHERE status = 'active';

-- Each time a reminder comes due: the user is told, and marks it sent once
-- they've sent the message themselves. The share page is /n/<id>.
CREATE TABLE nudges (
	id TEXT PRIMARY KEY,
	reminder_id TEXT NOT NULL REFERENCES reminders (id) ON DELETE CASCADE,
	debt_id TEXT NOT NULL REFERENCES debts (id) ON DELETE CASCADE,
	due_at TEXT NOT NULL,
	status TEXT NOT NULL DEFAULT 'due' CHECK (status IN ('due', 'sent', 'missed')),
	sent_at TEXT
);

CREATE INDEX nudges_debt ON nudges (debt_id, due_at);

-- Web Push subscriptions, one per browser the user enabled notifications in.
CREATE TABLE push_subscriptions (
	id TEXT PRIMARY KEY,
	user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
	endpoint TEXT NOT NULL UNIQUE,
	p256dh TEXT NOT NULL,
	auth TEXT NOT NULL,
	created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX push_subscriptions_user ON push_subscriptions (user_id);
