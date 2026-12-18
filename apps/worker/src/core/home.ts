/** Estimates in the user's home currency, at the latest European Central Bank rates. */
import type { User } from "../db/users.ts";
import { today } from "./dates.ts";
import { moneyView } from "./money.ts";
import { convertMinor, ratesOn } from "./rates.ts";

/** Reads the rates only if something is in another currency than the home currency. */
export async function homeConverter(db: D1Database, user: User, debts: { currency: string }[]) {
	const home = user.home_currency;
	const found =
		home && debts.some((d) => d.currency !== home) ? await ratesOn(db, today("UTC")) : null;
	const convert = (minor: number, currency: string): number | null => {
		if (!home) return null;
		if (currency === home) return minor;
		return found ? (convertMinor(minor, currency, home, found.rates)?.minor ?? null) : null;
	};
	return {
		home,
		/** The day the rates are from, or null if none were needed or found. */
		ratesFrom: found?.date ?? null,
		convert,
		/** Undefined when it's already in the home currency or can't be converted. */
		view(minor: number, currency: string) {
			const converted = currency === home ? null : convert(minor, currency);
			return converted === null || !home ? undefined : moneyView(converted, home);
		},
	};
}
