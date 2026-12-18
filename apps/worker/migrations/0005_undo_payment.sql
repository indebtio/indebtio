-- A confirmed payment can be undone when it was recorded or confirmed by
-- mistake. It stays on record as 'rejected', so it no longer counts, with
-- undone_at set to tell it apart from a report the creditor turned down.
ALTER TABLE payments ADD COLUMN undone_at TEXT;

-- As in 0004, and now a confirmed payment can be undone once: on an open debt,
-- or on one that was settled because it was paid in full.
DROP TRIGGER payments_decide_rules;
CREATE TRIGGER payments_decide_rules BEFORE UPDATE OF status ON payments
BEGIN
	SELECT RAISE(ABORT, 'money_rule:payment_undone') WHERE OLD.undone_at IS NOT NULL;
	SELECT RAISE(ABORT, 'money_rule:payment_decided')
	WHERE OLD.status <> 'pending'
		AND NOT (OLD.status = 'confirmed' AND NEW.status = 'rejected' AND NEW.undone_at IS NOT NULL);
	SELECT RAISE(ABORT, 'money_rule:undo_closed')
	WHERE OLD.status = 'confirmed' AND NOT EXISTS (
		SELECT 1 FROM debts d WHERE d.id = NEW.debt_id AND (
			d.status IN ('open', 'disputed')
			OR (d.status = 'settled' AND d.amount_minor <= (SELECT SUM(p.converted_minor)
				FROM payments p WHERE p.debt_id = d.id AND p.status = 'confirmed'))));
	SELECT RAISE(ABORT, 'money_rule:debt_closed')
	WHERE NEW.status = 'confirmed'
		AND (SELECT status FROM debts WHERE id = NEW.debt_id) NOT IN ('open', 'disputed');
	SELECT RAISE(ABORT, 'money_rule:overpaid')
	WHERE NEW.status = 'confirmed' AND NEW.converted_minor > (
		SELECT d.amount_minor - COALESCE((SELECT SUM(p.converted_minor) FROM payments p
			WHERE p.debt_id = d.id AND p.status = 'confirmed'), 0)
		FROM debts d WHERE d.id = NEW.debt_id);
END;

-- A closed debt stays closed, unless it was settled and an undone payment
-- leaves something to pay.
DROP TRIGGER debts_status_rules;
CREATE TRIGGER debts_status_rules BEFORE UPDATE OF status ON debts
BEGIN
	SELECT RAISE(ABORT, 'money_rule:debt_closed')
	WHERE OLD.status NOT IN ('open', 'disputed')
		AND NOT (OLD.status = 'settled' AND NEW.status IN ('open', 'disputed')
			AND OLD.amount_minor > COALESCE((SELECT SUM(p.converted_minor) FROM payments p
				WHERE p.debt_id = OLD.id AND p.status = 'confirmed'), 0));
END;
