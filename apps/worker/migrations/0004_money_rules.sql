-- The database has the last word on balances. The app checks first, to give a
-- clear message, but another request can change the debt between that check and
-- the write. A trigger that aborts undoes the whole batch. src/core/commit.ts
-- turns these codes into messages.

-- A payment only counts on an open debt, and never past the balance.
CREATE TRIGGER payments_insert_rules BEFORE INSERT ON payments
BEGIN
	SELECT RAISE(ABORT, 'money_rule:debt_closed')
	WHERE (SELECT status FROM debts WHERE id = NEW.debt_id) NOT IN ('open', 'disputed');
	SELECT RAISE(ABORT, 'money_rule:overpaid')
	WHERE NEW.status = 'confirmed' AND NEW.converted_minor > (
		SELECT d.amount_minor - COALESCE((SELECT SUM(p.converted_minor) FROM payments p
			WHERE p.debt_id = d.id AND p.status = 'confirmed'), 0)
		FROM debts d WHERE d.id = NEW.debt_id);
END;

-- A reported payment is confirmed or rejected once.
CREATE TRIGGER payments_decide_rules BEFORE UPDATE OF status ON payments
BEGIN
	SELECT RAISE(ABORT, 'money_rule:payment_decided') WHERE OLD.status <> 'pending';
	SELECT RAISE(ABORT, 'money_rule:debt_closed')
	WHERE NEW.status = 'confirmed'
		AND (SELECT status FROM debts WHERE id = NEW.debt_id) NOT IN ('open', 'disputed');
	SELECT RAISE(ABORT, 'money_rule:overpaid')
	WHERE NEW.status = 'confirmed' AND NEW.converted_minor > (
		SELECT d.amount_minor - COALESCE((SELECT SUM(p.converted_minor) FROM payments p
			WHERE p.debt_id = d.id AND p.status = 'confirmed'), 0)
		FROM debts d WHERE d.id = NEW.debt_id);
END;

-- The total of a closed debt is final, and is never less than what's been paid.
CREATE TRIGGER debts_amount_rules BEFORE UPDATE OF amount_minor ON debts
BEGIN
	SELECT RAISE(ABORT, 'money_rule:debt_closed') WHERE OLD.status NOT IN ('open', 'disputed');
	SELECT RAISE(ABORT, 'money_rule:below_paid')
	WHERE NEW.amount_minor < COALESCE((SELECT SUM(p.converted_minor) FROM payments p
		WHERE p.debt_id = NEW.id AND p.status = 'confirmed'), 0);
END;

-- A closed debt stays closed.
CREATE TRIGGER debts_status_rules BEFORE UPDATE OF status ON debts
BEGIN
	SELECT RAISE(ABORT, 'money_rule:debt_closed') WHERE OLD.status NOT IN ('open', 'disputed');
END;

-- The assistant's requestId, so a retried update_debt doesn't add money twice.
ALTER TABLE debt_events ADD COLUMN request_id TEXT;
CREATE UNIQUE INDEX debt_events_request ON debt_events (debt_id, request_id)
	WHERE request_id IS NOT NULL;
