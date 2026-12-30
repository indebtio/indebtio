/**
 * Everything between the user and one person: where they stand across all their
 * debts, and one payment that covers several of them.
 */
import { randomId } from "../crypto.ts";
import type { User } from "../db/users.ts";
import { commit } from "./commit.ts";
import { isoDate, today } from "./dates.ts";
import {
	balanceMinor,
	debtView,
	getDebts,
	listDebts,
	REPEAT_WINDOW,
	requestIdReused,
	type DebtWithBalance,
	type Direction,
} from "./debts.ts";
import { DomainError } from "./errors.ts";
import { matches, noMatch } from "./lookup.ts";
import { formatMoney, isCurrency, moneyView, toMinor } from "./money.ts";
import { normalizeName } from "./names.ts";
import { insertPayment, paymentView, type PaymentRow } from "./payments.ts";
import { totalsOf } from "./totals.ts";

/** The debts with one person. Several people who match is an error that names them. */
function ofOnePerson(debts: DebtWithBalance[], person: string): DebtWithBalance[] {
	const found = matches(debts, person);
	const names = new Map(
		found.map((d) => [normalizeName(d.counterparty_name), d.counterparty_name]),
	);
	if (names.size > 1) {
		throw new DomainError(
			`"${person}" could be ${[...names.values()].join(" or ")}. Ask the user who they mean, then call again with the whole name.`,
		);
	}
	return found;
}

export async function getPerson(db: D1Database, user: User, person: string) {
	const all = await listDebts(db, user.id, { status: "all" });
	const found = ofOnePerson(all, person);
	const open = found.filter((d) => !d.closed_at);
	if (!found.length) throw noMatch(person, all);
	return {
		name: found[0]!.counterparty_name,
		...(await totalsOf(db, user, open)),
		debts: open.map((d) => debtView(d, user.timezone)),
		closedDebts: found.length - open.length,
	};
}

export interface SpreadInput {
	person: string;
	direction?: Direction;
	amount: string;
	currency?: string;
	paidOn?: string;
	note?: string;
	requestId?: string;
	confirmDuplicate?: boolean;
}

/** The one value they all have, or an error that says what to choose between. */
function only<T extends string>(values: T[], question: (choices: T[]) => string): T {
	const choices = [...new Set(values)];
	if (choices.length > 1) throw new DomainError(question(choices));
	return choices[0]!;
}

/**
 * Records one payment over a person's open debts in its currency, the one due
 * first before the others. All of it is recorded, or nothing is.
 */
export async function spreadPayment(db: D1Database, user: User, input: SpreadInput) {
	const answer = async (payments: PaymentRow[], repeated: boolean) => {
		const debts = await getDebts(
			db,
			user.id,
			payments.map((p) => p.debt_id),
		);
		const { currency, spread_minor } = payments[0]!;
		return {
			name: debts[0]!.counterparty_name,
			amount: moneyView(spread_minor!, currency),
			payments: payments.map((p) => ({ debtId: p.debt_id, ...paymentView(p) })),
			debts: debts.map((d) => debtView(d, user.timezone)),
			repeated,
		};
	};
	/** What an earlier call with this requestId recorded. */
	const findEarlier = async () => {
		if (!input.requestId) return null;
		const { results } = await db
			.prepare(
				`SELECT p.* FROM payments p JOIN debts d ON d.id = p.debt_id
				 WHERE d.user_id = ? AND p.request_id = ? AND p.spread_minor IS NOT NULL ORDER BY p.rowid`,
			)
			.bind(user.id, input.requestId)
			.all<PaymentRow>();
		const first = results[0];
		if (!first) return null;
		const currency = (input.currency ?? first.currency).toUpperCase();
		if (first.currency !== currency || first.spread_minor !== toMinor(input.amount, currency)) {
			throw requestIdReused(`a payment of ${formatMoney(first.spread_minor!, first.currency)}`);
		}
		return answer(results, true);
	};
	const earlier = await findEarlier();
	if (earlier) return earlier;

	const open = await listDebts(db, user.id, { status: "open" });
	let debts = ofOnePerson(open, input.person);
	if (!debts.length) throw noMatch(input.person, open);
	const name = debts[0]!.counterparty_name;
	const direction =
		input.direction ??
		only(
			debts.map((d) => d.direction),
			() =>
				`The user and ${name} owe each other money. Ask who paid, then call again with direction: owed_to_me if ${name} paid the user, owed_by_me if the user paid ${name}.`,
		);
	debts = debts.filter((d) => d.direction === direction);
	const wanted = input.currency?.toUpperCase();
	if (wanted && !isCurrency(wanted)) {
		throw new DomainError(`${wanted} isn't an ISO 4217 currency code.`);
	}
	const currency =
		wanted ??
		only(
			debts.map((d) => d.currency),
			(all) => `The debts with ${name} are in ${all.join(" and ")}. Say which currency was paid.`,
		);
	debts = debts.filter((d) => d.currency === currency);
	const total = debts.reduce((sum, d) => sum + balanceMinor(d), 0);
	const amountMinor = toMinor(input.amount, currency);
	if (!input.confirmDuplicate) await checkRepeat(db, user, name, debts, amountMinor, currency);
	if (amountMinor > total) {
		throw new DomainError(
			total
				? `That's more than what's left on all the debts with ${name} in ${currency} (${formatMoney(total, currency)}).`
				: `There's no open debt with ${name} in ${currency} that this payment could count for. One debt can take a payment in another currency: use record_payment.`,
		);
	}
	const day = today(user.timezone);
	const paidOn = input.paidOn ? isoDate(input.paidOn, "payment date") : day;
	if (paidOn > day) {
		throw new DomainError(`The payment date ${paidOn} is in the future; today is ${day}.`);
	}

	const parts: { debt: DebtWithBalance; minor: number }[] = [];
	let left = amountMinor;
	for (const debt of debts) {
		if (!left) break;
		const minor = Math.min(left, balanceMinor(debt));
		if (paidOn < debt.lent_on) {
			throw new DomainError(
				`The payment date is before one of the debts began (${debt.lent_on}). Record it on the debt it was for, with record_payment.`,
			);
		}
		if (minor) parts.push({ debt, minor });
		left -= minor;
	}

	const note = input.note?.trim().slice(0, 280) || null;
	const ids = parts.map(() => randomId());
	try {
		await commit(
			db,
			parts.flatMap(({ debt, minor }, i) =>
				insertPayment(db, debt, {
					id: ids[i]!,
					amountMinor: minor,
					currency,
					convertedMinor: minor,
					fxRate: null,
					paidOn,
					note,
					details: { amountMinor: minor, paid: undefined, paidOn },
					requestId: input.requestId,
					confirmDuplicate: input.confirmDuplicate,
					spreadMinor: amountMinor,
				}),
			),
		);
	} catch (error) {
		// The same call may have been recorded by another request a moment ago.
		const recorded = await findEarlier();
		if (recorded) return recorded;
		throw error;
	}
	const { results } = await db
		.prepare("SELECT * FROM payments WHERE id IN (SELECT value FROM json_each(?)) ORDER BY rowid")
		.bind(JSON.stringify(ids))
		.all<PaymentRow>();
	return answer(results, false);
}

/** The same two likely repeats as in recordPayment, over all of the person's debts. */
async function checkRepeat(
	db: D1Database,
	user: User,
	name: string,
	debts: DebtWithBalance[],
	amountMinor: number,
	currency: string,
) {
	const { results } = await db
		.prepare(
			`SELECT p.*, d.counterparty_name FROM payments p JOIN debts d ON d.id = p.debt_id
			 WHERE d.user_id = ? AND p.currency = ? AND p.undone_at IS NULL
			   AND (p.status = 'pending' OR (p.spread_minor = ? AND p.created_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now', ?)))`,
		)
		.bind(user.id, currency, amountMinor, REPEAT_WINDOW)
		.all<PaymentRow & { counterparty_name: string }>();
	const ids = new Set(debts.map((d) => d.id));
	const pending = results.find((p) => p.status === "pending" && ids.has(p.debt_id));
	if (pending) {
		throw new DomainError(
			`${name} already reported a payment of ${formatMoney(pending.amount_minor, currency)} (paid ${pending.paid_on}) that's waiting for the user to confirm it (paymentId ${pending.id}). If it's part of this one, answer it with respond_to_payment first. If it's a different one, call again with confirmDuplicate: true.`,
		);
	}
	const recent = results.find(
		(p) => p.status !== "pending" && normalizeName(p.counterparty_name) === normalizeName(name),
	);
	if (recent) {
		throw new DomainError(
			`This looks like a repeat: a payment of ${formatMoney(amountMinor, currency)} over the debts with ${name} was recorded a few minutes ago. If the user means a second payment, call again with confirmDuplicate: true. Otherwise there's nothing to do.`,
		);
	}
}
