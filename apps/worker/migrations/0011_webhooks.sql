-- Addresses that get a signed POST when something happens (src/core/webhooks.ts).
CREATE TABLE webhooks (
	id TEXT PRIMARY KEY,
	user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
	url TEXT NOT NULL,
	-- JSON array of event names.
	events TEXT NOT NULL,
	created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX webhooks_user ON webhooks (user_id);

-- One row per event and webhook. Deleted after a week.
CREATE TABLE webhook_deliveries (
	id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
	webhook_id TEXT NOT NULL REFERENCES webhooks (id) ON DELETE CASCADE,
	event TEXT NOT NULL,
	debt_id TEXT NOT NULL,
	nudge_id TEXT,
	created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
	attempts INTEGER NOT NULL DEFAULT 0,
	status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'delivered', 'failed')),
	next_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
	last_result TEXT
);

CREATE INDEX webhook_deliveries_due ON webhook_deliveries (next_at) WHERE status = 'pending';
CREATE INDEX webhook_deliveries_webhook ON webhook_deliveries (webhook_id, created_at);

-- Triggers, so no code path that records an event can forget to queue it.
CREATE TRIGGER webhooks_debt_events AFTER INSERT ON debt_events
WHEN NEW.actor = 'debtor'
	AND NEW.type IN ('payment_reported', 'acknowledged', 'disputed', 'plan_proposed', 'message')
BEGIN
	INSERT INTO webhook_deliveries (webhook_id, event, debt_id)
	SELECT w.id, e.value, NEW.debt_id
	FROM debts d JOIN webhooks w ON w.user_id = d.user_id, json_each(w.events) e
	WHERE d.id = NEW.debt_id AND e.value = CASE NEW.type
		WHEN 'payment_reported' THEN 'payment.reported'
		WHEN 'acknowledged' THEN 'debt.acknowledged'
		WHEN 'disputed' THEN 'debt.disputed'
		WHEN 'plan_proposed' THEN 'plan.proposed'
		ELSE 'message.created'
	END;
END;

CREATE TRIGGER webhooks_nudges AFTER INSERT ON nudges
BEGIN
	INSERT INTO webhook_deliveries (webhook_id, event, debt_id, nudge_id)
	SELECT w.id, e.value, NEW.debt_id, NEW.id
	FROM debts d JOIN webhooks w ON w.user_id = d.user_id, json_each(w.events) e
	WHERE d.id = NEW.debt_id AND e.value = 'reminder.due';
END;
