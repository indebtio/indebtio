-- European Central Bank reference rates: how much of `currency` one euro buys.
-- Published on working days; filled by the cron job (src/core/rates.ts).
CREATE TABLE fx_rates (
	date TEXT NOT NULL,
	currency TEXT NOT NULL,
	rate_per_eur REAL NOT NULL CHECK (rate_per_eur > 0),
	PRIMARY KEY (date, currency)
) WITHOUT ROWID;

-- The last limitation warning sent for a debt: 90 or 30 (days before the
-- estimated date). Cleared when that date moves (src/core/limitation.ts).
ALTER TABLE debts ADD COLUMN limitation_warned INTEGER;
