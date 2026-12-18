-- Closed debts are deleted after the user's retention period, but never
-- without notice: deletion waits until 30 days after this was set.
ALTER TABLE debts ADD COLUMN deletion_warned_at TEXT;

CREATE INDEX debts_closed ON debts (closed_at) WHERE closed_at IS NOT NULL;
