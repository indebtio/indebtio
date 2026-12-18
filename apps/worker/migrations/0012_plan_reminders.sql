-- A reminder can follow the debt's accepted payment plan: it goes off for each
-- installment that isn't paid yet, days_before its due date. The repeat_*
-- columns stay NULL for these.
ALTER TABLE reminders ADD COLUMN follows_plan INTEGER NOT NULL DEFAULT 0;
ALTER TABLE reminders ADD COLUMN days_before INTEGER NOT NULL DEFAULT 0
	CHECK (days_before BETWEEN 0 AND 6);

-- What was left of the installment when the nudge came due; fills in {amount}.
ALTER TABLE nudges ADD COLUMN amount_minor INTEGER;
