/**
 * Exchange rates from the European Central Bank, which publishes about 30
 * currencies on working days around 16:00 in Frankfurt. Free, no key needed.
 */
import { DomainError } from "./errors.ts";
import { minorDigits } from "./money.ts";

const FEED = "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-";
/** Weekends and holidays use the last rate before them, but not an older one than this. */
const MAX_AGE_DAYS = 7;

export interface Rate {
	date: string;
	currency: string;
	rate: number;
}

/** Reads the ECB's XML: <Cube time="…"> with a <Cube currency="…" rate="…"/> for each currency. */
export function parseRates(xml: string): Rate[] {
	const rates: Rate[] = [];
	let date = "";
	const tag =
		/<Cube\s+(?:time=["'](\d{4}-\d{2}-\d{2})["']|currency=["']([A-Z]{3})["']\s+rate=["']([\d.]+)["'])/g;
	for (const [, time, currency, rate] of xml.matchAll(tag)) {
		if (time) date = time;
		else if (date && Number(rate) > 0)
			rates.push({ date, currency: currency!, rate: Number(rate) });
	}
	return rates;
}

export async function saveRates(db: D1Database, rates: Rate[]): Promise<void> {
	// One statement with the rows as JSON: a bound list would pass D1's 100-parameter limit.
	await db
		.prepare(
			`INSERT OR REPLACE INTO fx_rates (date, currency, rate_per_eur)
			 SELECT json_extract(value, '$.date'), json_extract(value, '$.currency'), json_extract(value, '$.rate')
			 FROM json_each(?)`,
		)
		.bind(JSON.stringify(rates))
		.run();
}

/**
 * Fetches today's rates once they're out. Runs with the cron job, but asks at
 * most once an hour. After a gap it reads the last 90 days instead.
 */
export async function updateRates(
	db: D1Database,
	now = new Date(),
	get: typeof fetch = fetch,
): Promise<number> {
	const row = await db.prepare("SELECT MAX(date) AS date FROM fx_rates").first<{
		date: string | null;
	}>();
	const latest = row?.date ?? null;
	const day = now.toISOString().slice(0, 10);
	if (latest) {
		const weekend = now.getUTCDay() === 0 || now.getUTCDay() === 6;
		const published = now.getUTCHours() >= 14;
		if (latest >= day || weekend || !published || now.getUTCMinutes() >= 15) return 0;
	}
	const gap = latest ? (Date.parse(day) - Date.parse(latest)) / 86_400_000 : Infinity;
	const response = await get(`${FEED}${gap > 3 ? "hist-90d" : "daily"}.xml`);
	if (!response.ok) throw new Error(`ECB rates: HTTP ${response.status}`);
	const rates = parseRates(await response.text());
	if (!rates.length) throw new Error("ECB rates: nothing found in the feed");
	await saveRates(db, rates);
	return rates.length;
}

/** The rates that apply on a date, by currency (EUR is 1), or null if there are none that recent. */
export async function ratesOn(
	db: D1Database,
	date: string,
): Promise<{ date: string; rates: Map<string, number> } | null> {
	const { results } = await db
		.prepare(
			`SELECT date, currency, rate_per_eur FROM fx_rates
			 WHERE date = (SELECT MAX(date) FROM fx_rates WHERE date <= ?1 AND date >= date(?1, '-${MAX_AGE_DAYS} days'))`,
		)
		.bind(date)
		.all<{ date: string; currency: string; rate_per_eur: number }>();
	if (!results.length) return null;
	const rates = new Map(results.map((r) => [r.currency, r.rate_per_eur]));
	rates.set("EUR", 1);
	return { date: results[0]!.date, rates };
}

/** Converts minor units, or returns null if the ECB doesn't cover one of the currencies. */
export function convertMinor(
	minor: number,
	from: string,
	to: string,
	rates: Map<string, number>,
): { minor: number; rate: number } | null {
	if (from === to) return { minor, rate: 1 };
	const a = rates.get(from);
	const b = rates.get(to);
	if (!a || !b) return null;
	const rate = b / a;
	return {
		minor: Math.round((minor / 10 ** minorDigits(from)) * rate * 10 ** minorDigits(to)),
		rate,
	};
}

/** Converts a payment at the rate of the day it was made. */
export async function convertPayment(
	db: D1Database,
	payment: { minor: number; currency: string; paidOn: string },
	to: string,
): Promise<{ minor: number; rate: number }> {
	const found = await ratesOn(db, payment.paidOn);
	const converted = found && convertMinor(payment.minor, payment.currency, to, found.rates);
	if (!converted) {
		throw new DomainError(
			found
				? `There's no exchange rate between ${payment.currency} and ${to}. Agree on what the payment counts for in ${to}, and use that amount.`
				: `There's no exchange rate for ${payment.paidOn}. Agree on what the payment counts for in ${to}, and use that amount.`,
		);
	}
	if (converted.minor < 1) throw new DomainError(`That's less than the smallest amount in ${to}.`);
	return converted;
}

/** Currencies with a recent rate, for choosing one on the debt page. */
export async function ratedCurrencies(db: D1Database, date: string): Promise<string[]> {
	const found = await ratesOn(db, date);
	return found ? [...found.rates.keys()].sort() : [];
}
