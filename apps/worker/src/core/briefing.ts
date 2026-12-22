/**
 * The briefing: what needs the user's attention, and what the other people did
 * since the user last asked. Everything a push notification would announce
 * also waits here, so nothing is missed without notifications.
 */
import type { User } from "../db/users.ts";
import { addInterval, today } from "./dates.ts";
import { balanceMinor, listDebts } from "./debts.ts";
import { eventView, type EventRow } from "./events.ts";
import { homeConverter } from "./home.ts";
import { formatMoney, toDecimal } from "./money.ts";
import { paymentView, type PaymentRow } from "./payments.ts";
import { dueNudges } from "./reminders.ts";
import { listDeletingSoon } from "./retention.ts";
import type { Links } from "./access.ts";

/** Debtor actions worth reporting, and the outcome of an abuse review. Their messages are listed in full under newMessages. */
const NEWS = [
	"acknowledged",
	"payment_reported",
	"plan_proposed",
	"disputed",
	"abuse_report",
	"abuse_reviewed",
];

/** The most news and messages in one briefing. The rest come in the next one. */
const MAX_NEWS = 100;
const MAX_MESSAGES = 50;

export async function getBriefing(
	db: D1Database,
	user: User,
	links: Links,
	/** A script that polls must not use up the news the assistant hasn't told the user yet. */
	{ markSeen = true } = {},
) {
	const now = new Date().toISOString();
	const since = user.briefing_seen_at;
	const day = today(user.timezone);
	const soon = addInterval(day, "day", 7);

	const [debts, news, messages, pending, proposed, remindersDue, deletingSoon] = await Promise.all([
		listDebts(db, user.id, { status: "open" }),
		db
			.prepare(
				`SELECT e.*, d.counterparty_name, d.currency FROM debt_events e JOIN debts d ON d.id = e.debt_id
				 WHERE d.user_id = ? AND e.type IN (${NEWS.map(() => "?").join(", ")})
				   AND e.created_at > ? ORDER BY e.id LIMIT ${MAX_NEWS + 1}`,
			)
			.bind(user.id, ...NEWS, since ?? "")
			.all<EventRow & { counterparty_name: string; currency: string }>(),
		db
			.prepare(
				`SELECT m.debt_id, m.kind, m.body, m.created_at, d.counterparty_name FROM messages m
				 JOIN debts d ON d.id = m.debt_id
				 WHERE d.user_id = ? AND m.author = 'debtor' AND m.created_at > ? ORDER BY m.created_at, m.rowid LIMIT ${MAX_MESSAGES + 1}`,
			)
			.bind(user.id, since ?? "")
			.all<{
				debt_id: string;
				kind: string;
				body: string;
				created_at: string;
				counterparty_name: string;
			}>(),
		db
			.prepare(
				`SELECT p.*, d.counterparty_name, d.currency AS debt_currency FROM payments p JOIN debts d ON d.id = p.debt_id
				 WHERE d.user_id = ? AND p.status = 'pending' AND d.status IN ('open', 'disputed') ORDER BY p.created_at`,
			)
			.bind(user.id)
			.all<PaymentRow & { counterparty_name: string; debt_currency: string }>(),
		db
			.prepare(
				`SELECT p.id, p.debt_id, p.installment_minor, p.interval, p.start_on, d.counterparty_name, d.currency
				 FROM payment_plans p JOIN debts d ON d.id = p.debt_id
				 WHERE d.user_id = ? AND p.status = 'proposed' AND d.status IN ('open', 'disputed')`,
			)
			.bind(user.id)
			.all<{
				id: string;
				debt_id: string;
				installment_minor: number;
				interval: string;
				start_on: string;
				counterparty_name: string;
				currency: string;
			}>(),
		dueNudges(db, links, user.id),
		listDeletingSoon(db, user.id),
	]);

	// Totals per currency for open debts, both ways.
	const totals = new Map<string, { owedToMe: number; owedByMe: number }>();
	for (const debt of debts) {
		const total = totals.get(debt.currency) ?? { owedToMe: 0, owedByMe: 0 };
		if (debt.direction === "owed_to_me") total.owedToMe += balanceMinor(debt);
		else total.owedByMe += balanceMinor(debt);
		totals.set(debt.currency, total);
	}

	// One estimate of it all in the home currency. Currencies the ECB doesn't cover are left out, and named.
	const home = await homeConverter(db, user, debts);
	const estimate = { owedToMe: 0, owedByMe: 0 };
	const leftOut: string[] = [];
	for (const [currency, t] of totals) {
		const toMe = home.convert(t.owedToMe, currency);
		const byMe = home.convert(t.owedByMe, currency);
		if (toMe === null || byMe === null) leftOut.push(currency);
		else {
			estimate.owedToMe += toMe;
			estimate.owedByMe += byMe;
		}
	}

	const summary = (d: (typeof debts)[number]) => ({
		debtId: d.id,
		direction: d.direction,
		counterpartyName: d.counterparty_name,
		balance: formatMoney(balanceMinor(d), d.currency),
		dueOn: d.due_on,
	});

	// One more than fits was read, to know whether any are left. The next briefing
	// starts just before the first one left out, so nothing is skipped.
	const leftOver = [news.results[MAX_NEWS], messages.results[MAX_MESSAGES]].flatMap((row) =>
		row ? [new Date(Date.parse(row.created_at) - 1).toISOString()] : [],
	);

	const briefing = {
		since,
		today: day,
		remindersDue,
		news: news.results.slice(0, MAX_NEWS).map((row) => ({
			debtId: row.debt_id,
			counterpartyName: row.counterparty_name,
			...eventView(row, row.currency),
		})),
		newMessages: messages.results.slice(0, MAX_MESSAGES).map((m) => ({
			debtId: m.debt_id,
			from: m.counterparty_name,
			kind: m.kind,
			text: m.body,
			at: m.created_at,
		})),
		paymentsToConfirm: pending.results.map((p) => ({
			debtId: p.debt_id,
			counterpartyName: p.counterparty_name,
			...paymentView(p, p.debt_currency),
		})),
		plansToAnswer: proposed.results.map((p) => ({
			planId: p.id,
			debtId: p.debt_id,
			counterpartyName: p.counterparty_name,
			installment: toDecimal(p.installment_minor, p.currency),
			currency: p.currency,
			interval: p.interval,
			startOn: p.start_on,
		})),
		disputed: debts.filter((d) => d.status === "disputed").map(summary),
		overdue: debts.filter((d) => d.due_on && d.due_on < day).map(summary),
		dueThisWeek: debts.filter((d) => d.due_on && d.due_on >= day && d.due_on <= soon).map(summary),
		totals: [...totals].map(([currency, t]) => ({
			currency,
			owedToMe: toDecimal(t.owedToMe, currency),
			owedByMe: toDecimal(t.owedByMe, currency),
			net: toDecimal(t.owedToMe - t.owedByMe, currency),
		})),
		/** Closed debts that will be deleted automatically (the user's retention setting). */
		deletingSoon,
		/** Only when there's more than the home currency to add up. */
		homeEstimate:
			home.home && home.ratesFrom
				? {
						currency: home.home,
						owedToMe: toDecimal(estimate.owedToMe, home.home),
						owedByMe: toDecimal(estimate.owedByMe, home.home),
						net: toDecimal(estimate.owedToMe - estimate.owedByMe, home.home),
						ratesFrom: home.ratesFrom,
						leftOut,
					}
				: null,
		openDebts: debts.length,
	};

	if (markSeen) {
		const seen = [now, ...leftOver].sort()[0]!;
		await db
			.prepare("UPDATE users SET briefing_seen_at = ? WHERE id = ?")
			.bind(seen, user.id)
			.run();
	}
	return { briefing, more: leftOver.length > 0 };
}
