-- Debts both ways, payments, the debtor page's access, the message thread and payment plans.
-- Amounts are integers in the currency's minor unit (øre, cents). Dates are ISO 8601.

CREATE TABLE debts (
	id TEXT PRIMARY KEY,
	user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
	-- owed_to_me: the other person owes the user (gets a debt page).
	-- owed_by_me: the user owes the other person (no debt page; Indebtio reminds the user).
	direction TEXT NOT NULL CHECK (direction IN ('owed_to_me', 'owed_by_me')),
	-- The other person's display name. The only thing stored about them.
	counterparty_name TEXT NOT NULL,
	-- The total owed: the original amount plus additions and corrections.
	amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
	currency TEXT NOT NULL,
	country TEXT,
	lent_on TEXT NOT NULL,
	due_on TEXT,
	-- What it was for. Shown on the debt page.
	note TEXT,
	status TEXT NOT NULL DEFAULT 'open'
		CHECK (status IN ('open', 'disputed', 'settled', 'forgiven', 'written_off')),
	close_reason TEXT,
	closed_at TEXT,
	-- The assistant's requestId, so a retried create_debt doesn't record the debt twice.
	request_id TEXT,
	created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
	updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX debts_user ON debts (user_id, status);
CREATE UNIQUE INDEX debts_request ON debts (user_id, request_id) WHERE request_id IS NOT NULL;

-- The debt page link and access code. Only hashes are stored: the link token is
-- 128-bit random, and the code hash is salted with the token, so neither can be
-- recovered from the database. regenerate_access replaces the row.
CREATE TABLE debt_access (
	id TEXT PRIMARY KEY,
	debt_id TEXT NOT NULL UNIQUE REFERENCES debts (id) ON DELETE CASCADE,
	token_hash TEXT NOT NULL UNIQUE,
	code_hash TEXT NOT NULL,
	failed_attempts INTEGER NOT NULL DEFAULT 0,
	locked_until TEXT,
	created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE payments (
	id TEXT PRIMARY KEY,
	debt_id TEXT NOT NULL REFERENCES debts (id) ON DELETE CASCADE,
	reported_by TEXT NOT NULL CHECK (reported_by IN ('creditor', 'debtor')),
	amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
	currency TEXT NOT NULL,
	-- Set when the payment's currency differs from the debt's (ECB rate of paid_on).
	fx_rate REAL,
	-- The amount in the debt's currency; what counts towards the balance.
	converted_minor INTEGER NOT NULL CHECK (converted_minor > 0),
	paid_on TEXT NOT NULL,
	note TEXT,
	-- Creditor-reported payments are confirmed at once; debtor-reported ones wait.
	status TEXT NOT NULL CHECK (status IN ('pending', 'confirmed', 'rejected')),
	-- The assistant's requestId, so a retried record_payment doesn't count twice.
	request_id TEXT,
	created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
	decided_at TEXT
);

CREATE INDEX payments_debt ON payments (debt_id, status);
CREATE UNIQUE INDEX payments_request ON payments (debt_id, request_id) WHERE request_id IS NOT NULL;

-- The thread between creditor and debtor on one debt.
CREATE TABLE messages (
	id TEXT PRIMARY KEY,
	debt_id TEXT NOT NULL REFERENCES debts (id) ON DELETE CASCADE,
	author TEXT NOT NULL CHECK (author IN ('creditor', 'debtor')),
	kind TEXT NOT NULL CHECK (kind IN ('message', 'dispute', 'plan')),
	body TEXT NOT NULL,
	created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX messages_debt ON messages (debt_id, created_at);

-- A payment plan the debtor proposed. Installments are derived from it
-- (start_on, then every interval) and matched to confirmed payments in order.
CREATE TABLE payment_plans (
	id TEXT PRIMARY KEY,
	debt_id TEXT NOT NULL REFERENCES debts (id) ON DELETE CASCADE,
	installment_minor INTEGER NOT NULL CHECK (installment_minor > 0),
	interval TEXT NOT NULL CHECK (interval IN ('weekly', 'every_2_weeks', 'monthly')),
	start_on TEXT NOT NULL,
	status TEXT NOT NULL DEFAULT 'proposed'
		CHECK (status IN ('proposed', 'accepted', 'declined', 'withdrawn')),
	created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
	decided_at TEXT
);

CREATE INDEX payment_plans_debt ON payment_plans (debt_id, status);

-- Append-only log of everything that happened to a debt: the timeline and the
-- evidence trail. Acknowledgments and abuse reports live only here.
CREATE TABLE debt_events (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	debt_id TEXT NOT NULL REFERENCES debts (id) ON DELETE CASCADE,
	type TEXT NOT NULL,
	actor TEXT NOT NULL CHECK (actor IN ('creditor', 'debtor', 'system')),
	payload TEXT NOT NULL DEFAULT '{}',
	created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX debt_events_debt ON debt_events (debt_id, id);
CREATE INDEX debt_events_new ON debt_events (created_at);

-- get_briefing reports what happened since this moment.
ALTER TABLE users ADD COLUMN briefing_seen_at TEXT;

-- Indebtio is English only.
ALTER TABLE users DROP COLUMN locale;
