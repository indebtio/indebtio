-- Abuse reports wait for the operator on /admin. A debt's report is waiting
-- while abuse_reported_at is set and abuse_reviewed_at isn't. Dismissing it
-- clears abuse_reported_at (reminders resume); upholding it sets
-- abuse_reviewed_at (reminders stay paused). A new report starts over.
ALTER TABLE debts ADD COLUMN abuse_reviewed_at TEXT;

CREATE INDEX debts_abuse ON debts (abuse_reported_at) WHERE abuse_reported_at IS NOT NULL;

-- Set by the operator: the account can't make new debt pages.
ALTER TABLE users ADD COLUMN blocked_at TEXT;
