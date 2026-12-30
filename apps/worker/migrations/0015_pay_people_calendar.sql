-- How the other person can pay, shown on the debt page once they've entered the
-- code. Set only on the account page (src/core/pay.ts).
ALTER TABLE users ADD COLUMN pay_name TEXT;
ALTER TABLE users ADD COLUMN pay_iban TEXT;
ALTER TABLE users ADD COLUMN pay_link TEXT;
ALTER TABLE users ADD COLUMN pay_note TEXT;

-- The private calendar address (src/core/calendar.ts). Only its hash is stored.
ALTER TABLE users ADD COLUMN calendar_hash TEXT;
CREATE UNIQUE INDEX users_calendar ON users (calendar_hash) WHERE calendar_hash IS NOT NULL;

-- The whole amount, when one payment was spread over several debts (src/core/people.ts).
ALTER TABLE payments ADD COLUMN spread_minor INTEGER;
