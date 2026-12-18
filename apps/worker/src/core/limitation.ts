/**
 * Limitation: in many countries a debt can no longer be claimed after some
 * years. Indebtio estimates the date for money owed to the user, and warns 90
 * and 30 days before. It informs, and never blocks anything.
 */
import { COUNTRY_PACKS, countryPack } from "./countries/index.ts";
import { addInterval, today } from "./dates.ts";
import { OPEN_STATUSES, type DebtRow } from "./debts.ts";
import type { PushMessage } from "./push.ts";

/** Days before the estimated date when the user is warned. */
const WARN_DAYS = [90, 30] as const;

export interface Limitation {
	estimatedDate: string;
	daysLeft: number;
	/** True from 90 days before. */
	warn: boolean;
	basis: string;
	disclaimer: string;
}

/** `acknowledgedAt` is the latest time the other person confirmed the debt on its page. */
export function limitation(
	debt: Pick<DebtRow, "direction" | "status" | "country" | "lent_on" | "due_on">,
	acknowledgedAt: string | null,
	timeZone?: string | null,
): Limitation | null {
	const pack = countryPack(debt.country);
	if (!pack || debt.direction !== "owed_to_me" || !OPEN_STATUSES.includes(debt.status)) return null;
	const due = debt.due_on ?? debt.lent_on;
	const acknowledged = pack.acknowledgmentRestarts ? acknowledgedAt?.slice(0, 10) : null;
	const from = acknowledged && acknowledged > due ? acknowledged : due;
	const estimatedDate = addInterval(from, "month", pack.limitationYears * 12);
	const daysLeft = Math.round(
		(Date.parse(estimatedDate) - Date.parse(today(timeZone))) / 86_400_000,
	);
	return {
		estimatedDate,
		daysLeft,
		warn: daysLeft <= WARN_DAYS[0],
		basis: `${pack.limitationYears} years in ${pack.name}, counted from ${
			from === due
				? debt.due_on
					? "the due date"
					: "the day it was lent"
				: "the last time they confirmed it"
		}. ${pack.source}.`,
		disclaimer: `An estimate, not legal advice${pack.verified ? "" : ", and this country's rules haven't been checked by a lawyer yet"}. ${pack.caveat}`,
	};
}

/** The latest acknowledgment of each of the user's debts. */
export async function latestAcknowledgments(
	db: D1Database,
	userId: string,
): Promise<Map<string, string>> {
	const { results } = await db
		.prepare(
			`SELECT e.debt_id, MAX(e.created_at) AS at FROM debt_events e JOIN debts d ON d.id = e.debt_id
			 WHERE d.user_id = ? AND e.type = 'acknowledged' GROUP BY e.debt_id`,
		)
		.bind(userId)
		.all<{ debt_id: string; at: string }>();
	return new Map(results.map((r) => [r.debt_id, r.at]));
}

/** The cron job's part: marks debts that just passed 90 or 30 days, and returns who to tell. */
export async function runLimitationWarnings(
	db: D1Database,
	now = new Date(),
): Promise<{ userId: string; message: PushMessage }[]> {
	const day = now.toISOString().slice(0, 10);
	const statements = COUNTRY_PACKS.flatMap((pack) =>
		// 30 first, so a debt already that close gets one warning and not two.
		[...WARN_DAYS].reverse().map((days) => {
			const due = "COALESCE(due_on, lent_on)";
			const from = pack.acknowledgmentRestarts
				? `max(${due}, COALESCE((SELECT date(MAX(created_at)) FROM debt_events
				     WHERE debt_id = debts.id AND type = 'acknowledged'), ${due}))`
				: due;
			return db
				.prepare(
					`UPDATE debts SET limitation_warned = ?1 WHERE country = ?2 AND direction = 'owed_to_me'
					   AND status IN ('open', 'disputed') AND (limitation_warned IS NULL OR limitation_warned > ?1)
					   AND date(${from}, '+${pack.limitationYears} years') BETWEEN ?3 AND date(?3, '+' || ?1 || ' days')
					 RETURNING id, user_id, counterparty_name`,
				)
				.bind(days, pack.country, day);
		}),
	);
	const batches = await db.batch<{ id: string; user_id: string; counterparty_name: string }>(
		statements,
	);
	return batches.flatMap(({ results }) =>
		results.map((debt) => ({
			userId: debt.user_id,
			message: {
				title: `An old debt with ${debt.counterparty_name} needs a look`,
				body: "It may be too old to claim soon. Ask your assistant what's new.",
				url: "/account",
				tag: `debt-${debt.id}`,
			},
		})),
	);
}
