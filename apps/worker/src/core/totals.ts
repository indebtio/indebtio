/** What's open in each currency, both ways, and one estimate of it all in the home currency. */
import type { User } from "../db/users.ts";
import { balanceMinor, type DebtWithBalance } from "./debts.ts";
import { homeConverter } from "./home.ts";
import { toDecimal } from "./money.ts";

interface Sides {
	owedToMe: number;
	owedByMe: number;
}

const view = (sides: Sides, currency: string) => ({
	currency,
	owedToMe: toDecimal(sides.owedToMe, currency),
	owedByMe: toDecimal(sides.owedByMe, currency),
	net: toDecimal(sides.owedToMe - sides.owedByMe, currency),
});

export async function totalsOf(db: D1Database, user: User, debts: DebtWithBalance[]) {
	const byCurrency = new Map<string, Sides>();
	for (const debt of debts) {
		const sides = byCurrency.get(debt.currency) ?? { owedToMe: 0, owedByMe: 0 };
		sides[debt.direction === "owed_to_me" ? "owedToMe" : "owedByMe"] += balanceMinor(debt);
		byCurrency.set(debt.currency, sides);
	}
	const home = await homeConverter(db, user, debts);
	const estimate = { owedToMe: 0, owedByMe: 0 };
	/** Currencies the ECB doesn't cover, named so the user knows what's missing. */
	const leftOut: string[] = [];
	for (const [currency, sides] of byCurrency) {
		const toMe = home.convert(sides.owedToMe, currency);
		const byMe = home.convert(sides.owedByMe, currency);
		if (toMe === null || byMe === null) leftOut.push(currency);
		else {
			estimate.owedToMe += toMe;
			estimate.owedByMe += byMe;
		}
	}
	return {
		totals: [...byCurrency].map(([currency, sides]) => view(sides, currency)),
		/** Only when there's more than the home currency to add up. */
		homeEstimate:
			home.home && home.ratesFrom
				? { ...view(estimate, home.home), ratesFrom: home.ratesFrom, leftOut }
				: null,
	};
}
