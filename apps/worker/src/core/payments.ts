/**
 * Payments. The creditor's own reports count at once; the debtor's wait for
 * the creditor to confirm them. When the balance reaches zero the debt is
 * marked settled. A payment in another currency counts at the European Central
 * Bank's rate for the day it was made, or for what the two agreed on.
 */
import { randomId } from "../crypto.ts";
import type { User } from "../db/users.ts";
import { commit } from "./commit.ts";
import { addInterval, isoDate, today } from "./dates.ts";
import {
	balanceMinor,
	getDebt,
	OPEN_STATUSES,
	REPEAT_WINDOW,
	requestIdReused,
	settleIfPaid,
	type DebtWithBalance,
} from "./debts.ts";
import { DomainError, notFound } from "./errors.ts";
import { event } from "./events.ts";
import { formatMoney, isCurrency, moneyView, toMinor } from "./money.ts";
import { convertPayment } from "./rates.ts";

export interface PaymentRow {
	id: string;
	debt_id: string;
	reported_by: "creditor" | "debtor";
	amount_minor: number;
	currency: string;
	fx_rate: number | null;
	converted_minor: number;
	paid_on: string;
	note: string | null;
	status: "pending" | "confirmed" | "rejected";
	request_id: string | null;
	created_at: string;
	decided_at: string | null;
	/** Set when a confirmed payment was undone; its status is then "rejected", so it doesn't count. */
	undone_at: string | null;
	/** The whole amount, when this is one part of a payment spread over several debts. */
	spread_minor: number | null;
}

/** `debtCurrency` adds what a payment in another currency counts for. */
export function paymentView(payment: PaymentRow, debtCurrency?: string) {
	const converted = debtCurrency && debtCurrency !== payment.currency;
	return {
		id: payment.id,
		reportedBy: payment.reported_by,
		amount: moneyView(payment.amount_minor, payment.currency),
		countsAs: converted ? moneyView(payment.converted_minor, debtCurrency) : undefined,
		exchangeRate: converted && payment.fx_rate ? payment.fx_rate : undefined,
		paidOn: payment.paid_on,
		note: payment.note,
		noteFrom: !payment.note
			? null
			: payment.reported_by === "debtor"
				? ("other_person" as const)
				: ("user" as const),
		status: payment.undone_at ? ("undone" as const) : payment.status,
		reportedAt: payment.created_at,
		decidedAt: payment.decided_at,
		undoneAt: payment.undone_at,
	};
}

export interface PaymentInput {
	amount: string;
	currency?: string;
	/** What it counts for in the debt's currency, if they agreed on that instead of the ECB rate. */
	countsAs?: string;
	paidOn?: string;
	note?: string;
	/** Makes retries safe: a second call with the same id returns the first payment. */
	requestId?: string;
	/** Records it even if it looks like a repeat. */
	confirmDuplicate?: boolean;
}

/** Checks a payment against the debt and returns it in minor units. */
async function parsePayment(
	db: D1Database,
	debt: DebtWithBalance,
	input: PaymentInput,
	timeZone?: string | null,
) {
	if (!OPEN_STATUSES.includes(debt.status)) {
		throw new DomainError(`This debt is already ${debt.status.replace("_", " ")}.`);
	}
	const currency = (input.currency ?? debt.currency).toUpperCase();
	if (!isCurrency(currency)) throw new DomainError(`${currency} isn't an ISO 4217 currency code.`);
	const amountMinor = toMinor(input.amount, currency);
	const day = today(timeZone);
	const paidOn = input.paidOn ? isoDate(input.paidOn, "payment date") : day;
	if (paidOn < debt.lent_on) throw new DomainError("The payment date is before the debt began.");
	// Without the person's timezone (the debt page), allow for being a day ahead of UTC.
	if (paidOn > (timeZone ? day : addInterval(day, "day", 1))) {
		throw new DomainError(`The payment date ${paidOn} is in the future; today is ${day}.`);
	}
	let convertedMinor = amountMinor;
	let fxRate: number | null = null;
	if (currency !== debt.currency) {
		if (input.countsAs) convertedMinor = toMinor(input.countsAs, debt.currency);
		else {
			const payment = { minor: amountMinor, currency, paidOn };
			const converted = await convertPayment(db, payment, debt.currency);
			convertedMinor = converted.minor;
			fxRate = converted.rate;
		}
	}
	const balance = balanceMinor(debt);
	if (convertedMinor > balance) {
		throw new DomainError(
			fxRate
				? `${formatMoney(amountMinor, currency)} is ${formatMoney(convertedMinor, debt.currency)} at the rate for ${paidOn}, which is more than what's left to pay (${formatMoney(balance, debt.currency)}).`
				: `That's more than what's left to pay (${formatMoney(balance, debt.currency)}).`,
		);
	}
	const note = input.note?.trim().slice(0, 280) || null;
	/** For the timeline: what counts, and what was paid if that's another currency. */
	const details = {
		amountMinor: convertedMinor,
		paid: currency === debt.currency ? undefined : formatMoney(amountMinor, currency),
		paidOn,
	};
	return { amountMinor, currency, convertedMinor, fxRate, paidOn, note, details };
}

/** A payment that a new one may be repeating. Takes the debt, amount, currency and REPEAT_WINDOW. */
const LIKELY_REPEAT = `debt_id = ? AND amount_minor = ? AND currency = ? AND undone_at IS NULL
	AND (status = 'pending' OR (reported_by = 'creditor' AND created_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now', ?)))`;

const pick = ({ requestId, confirmDuplicate }: PaymentInput) => ({ requestId, confirmDuplicate });

/** The statements that record a payment the creditor reports, which counts at once. */
export function insertPayment(
	db: D1Database,
	debt: DebtWithBalance,
	payment: Awaited<ReturnType<typeof parsePayment>> & {
		id: string;
		requestId?: string;
		confirmDuplicate?: boolean;
		/** The whole amount, when this is one part of a payment over several debts. */
		spreadMinor?: number;
	},
): D1PreparedStatement[] {
	return [
		db
			.prepare(
				`INSERT INTO payments (id, debt_id, reported_by, amount_minor, currency, converted_minor,
				   fx_rate, paid_on, note, status, request_id, spread_minor, decided_at)
				 VALUES (?, ?, 'creditor', ${
						payment.confirmDuplicate
							? "?"
							: // Another request may have recorded the same payment since the check for repeats. The
								// missing amount makes the database refuse it; commit.ts has the message.
								`CASE WHEN EXISTS (SELECT 1 FROM payments WHERE ${LIKELY_REPEAT}) THEN NULL ELSE ? END`
					}, ?, ?, ?, ?, ?, 'confirmed', ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`,
			)
			.bind(
				payment.id,
				debt.id,
				...(payment.confirmDuplicate
					? []
					: [debt.id, payment.amountMinor, payment.currency, REPEAT_WINDOW]),
				payment.amountMinor,
				payment.currency,
				payment.convertedMinor,
				payment.fxRate,
				payment.paidOn,
				payment.note,
				payment.requestId ?? null,
				payment.spreadMinor ?? null,
			),
		event(db, debt.id, "payment_recorded", "creditor", {
			paymentId: payment.id,
			...payment.details,
		}),
		...settleIfPaid(db, debt.id, "creditor"),
	];
}

/** A payment the creditor reports. It counts at once. */
export async function recordPayment(
	db: D1Database,
	user: User,
	debtId: string,
	input: PaymentInput,
) {
	const debt = await getDebt(db, user.id, debtId);
	/** The payment an earlier call with this requestId recorded. */
	const findEarlier = async () => {
		if (!input.requestId) return null;
		const payment = await db
			.prepare("SELECT * FROM payments WHERE debt_id = ? AND request_id = ?")
			.bind(debt.id, input.requestId)
			.first<PaymentRow>();
		if (!payment) return null;
		const currency = (input.currency ?? debt.currency).toUpperCase();
		if (payment.currency !== currency || payment.amount_minor !== toMinor(input.amount, currency)) {
			throw requestIdReused(`a payment of ${formatMoney(payment.amount_minor, payment.currency)}`);
		}
		if (payment.undone_at) {
			throw new DomainError(
				"The payment this requestId recorded was undone, so nothing was recorded. To record it again, use a new requestId.",
			);
		}
		return { payment, debt: await getDebt(db, user.id, debt.id), repeated: true };
	};
	const earlier = await findEarlier();
	if (earlier) return earlier;
	const payment = await parsePayment(db, debt, input, user.timezone);
	if (!input.confirmDuplicate) await checkRepeat(db, debt, payment);
	const id = randomId();
	const statements = insertPayment(db, debt, { id, ...payment, ...pick(input) });
	try {
		await commit(db, statements);
	} catch (error) {
		// The same call may have been recorded by another request a moment ago.
		const earlier = await findEarlier();
		if (earlier) return earlier;
		throw error;
	}
	return {
		payment: await getPayment(db, id),
		debt: await getDebt(db, user.id, debt.id),
		repeated: false,
	};
}

/**
 * Two likely repeats: the other person already reported this payment on the
 * debt page (it should be confirmed, not recorded again), or the user recorded
 * the same amount minutes ago.
 */
async function checkRepeat(
	db: D1Database,
	debt: DebtWithBalance,
	{ amountMinor, currency }: { amountMinor: number; currency: string },
) {
	const { results } = await db
		.prepare(`SELECT * FROM payments WHERE ${LIKELY_REPEAT} ORDER BY created_at DESC`)
		.bind(debt.id, amountMinor, currency, REPEAT_WINDOW)
		.all<PaymentRow>();
	const amount = formatMoney(amountMinor, currency);
	const pending = results.find((p) => p.status === "pending");
	if (pending) {
		throw new DomainError(
			`${debt.counterparty_name} already reported a payment of ${amount} (paid ${pending.paid_on}) that's waiting for the user to confirm it (paymentId ${pending.id}). If it's the same payment, confirm it with respond_to_payment instead. If it's a different one, call again with confirmDuplicate: true.`,
		);
	}
	const recent = results[0];
	if (recent) {
		throw new DomainError(
			`This looks like a repeat: a payment of ${amount} on this debt was recorded a few minutes ago (paymentId ${recent.id}). If the user means a second payment, call again with confirmDuplicate: true. Otherwise there's nothing to do.`,
		);
	}
}

/**
 * A payment the debtor reports on the debt page. It waits for the creditor. A
 * second click on the button finds the first report: the missing status makes
 * the database refuse it, and commit.ts has the message.
 */
export async function reportPayment(db: D1Database, debt: DebtWithBalance, input: PaymentInput) {
	if (debt.direction !== "owed_to_me") throw notFound();
	const payment = await parsePayment(db, debt, input);
	const id = randomId();
	await commit(db, [
		db
			.prepare(
				`INSERT INTO payments (id, debt_id, reported_by, amount_minor, currency, converted_minor,
				   fx_rate, paid_on, note, status)
				 VALUES (?1, ?2, 'debtor', ?3, ?4, ?5, ?6, ?7, ?8, CASE WHEN EXISTS (
				   SELECT 1 FROM payments WHERE debt_id = ?2 AND reported_by = 'debtor' AND status = 'pending'
				     AND amount_minor = ?3 AND currency = ?4 AND paid_on = ?7 AND note IS ?8
				     AND created_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now', ?9)) THEN NULL ELSE 'pending' END)`,
			)
			.bind(
				id,
				debt.id,
				payment.amountMinor,
				payment.currency,
				payment.convertedMinor,
				payment.fxRate,
				payment.paidOn,
				payment.note,
				REPEAT_WINDOW,
			),
		event(db, debt.id, "payment_reported", "debtor", {
			paymentId: id,
			...payment.details,
		}),
	]);
	return getPayment(db, id);
}

/** The creditor confirms or rejects a payment the debtor reported. */
export async function respondToPayment(
	db: D1Database,
	userId: string,
	paymentId: string,
	decision: "confirm" | "reject",
	reason?: string,
) {
	const payment = await db
		.prepare(
			`SELECT p.* FROM payments p JOIN debts d ON d.id = p.debt_id WHERE p.id = ? AND d.user_id = ?`,
		)
		.bind(paymentId, userId)
		.first<PaymentRow>();
	if (!payment) throw notFound("payment");
	if (payment.status !== "pending")
		throw new DomainError(`This payment is already ${paymentView(payment).status}.`);
	const debt = await getDebt(db, userId, payment.debt_id);
	const note = reason?.trim().slice(0, 280) || null;
	const statements = [
		db
			.prepare(
				"UPDATE payments SET status = ?, decided_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?",
			)
			.bind(decision === "confirm" ? "confirmed" : "rejected", payment.id),
		event(
			db,
			debt.id,
			decision === "confirm" ? "payment_confirmed" : "payment_rejected",
			"creditor",
			{
				paymentId: payment.id,
				amountMinor: payment.converted_minor,
				reason: note,
			},
		),
	];
	if (decision === "confirm") {
		if (!OPEN_STATUSES.includes(debt.status)) {
			throw new DomainError(`This debt is already ${debt.status.replace("_", " ")}.`);
		}
		if (payment.converted_minor > balanceMinor(debt)) {
			throw new DomainError(
				`That's more than what's left to pay (${formatMoney(balanceMinor(debt), debt.currency)}). Reject it, or correct the debt's total first.`,
			);
		}
		statements.push(...settleIfPaid(db, debt.id, "creditor"));
	}
	await commit(db, statements);
	return { payment: await getPayment(db, payment.id), debt: await getDebt(db, userId, debt.id) };
}

/**
 * Takes back a payment that was recorded or confirmed by mistake. It stays in
 * the timeline. If it had settled the debt, the debt opens again.
 */
export async function undoPayment(
	db: D1Database,
	userId: string,
	paymentId: string,
	reason: string,
) {
	const payment = await db
		.prepare(
			`SELECT p.* FROM payments p JOIN debts d ON d.id = p.debt_id WHERE p.id = ? AND d.user_id = ?`,
		)
		.bind(paymentId, userId)
		.first<PaymentRow>();
	if (!payment) throw notFound("payment");
	if (payment.undone_at) throw new DomainError("This payment was already undone.");
	if (payment.status === "pending") {
		throw new DomainError(
			"This payment isn't confirmed yet, so there's nothing to undo. Reject it with respond_to_payment instead.",
		);
	}
	if (payment.status === "rejected") {
		throw new DomainError("This payment was rejected, so it doesn't count and can't be undone.");
	}
	const note = reason.trim().slice(0, 280);
	if (!note)
		throw new DomainError("Undoing a payment needs a reason, which the other person sees.");
	const debt = await getDebt(db, userId, payment.debt_id);
	const paidInFull = debt.status === "settled" && balanceMinor(debt) <= 0;
	if (!OPEN_STATUSES.includes(debt.status) && !paidInFull) {
		throw new DomainError(
			`This debt was closed as ${debt.status.replace("_", " ")}, so its payments can't be changed.`,
		);
	}
	await commit(db, [
		db
			.prepare(
				"UPDATE payments SET status = 'rejected', undone_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?",
			)
			.bind(payment.id),
		event(db, debt.id, "payment_undone", "creditor", {
			paymentId: payment.id,
			amountMinor: payment.converted_minor,
			paidOn: payment.paid_on,
			reason: note,
		}),
		...reopenIfOwed(db, debt.id),
	]);
	const after = await getDebt(db, userId, debt.id);
	return {
		payment: await getPayment(db, payment.id),
		debt: after,
		reopened: paidInFull && OPEN_STATUSES.includes(after.status),
	};
}

/**
 * Statements that open a settled debt again if something is left to pay. Like
 * settleIfPaid they read the stored amounts. A dispute that was still going on
 * when the debt was settled carries on.
 */
function reopenIfOwed(db: D1Database, debtId: string): D1PreparedStatement[] {
	const stillOwed = `id = ? AND status = 'settled' AND amount_minor > COALESCE(
		(SELECT SUM(converted_minor) FROM payments WHERE debt_id = debts.id AND status = 'confirmed'), 0)`;
	return [
		db
			.prepare(
				`INSERT INTO debt_events (debt_id, type, actor)
				 SELECT id, 'reopened', 'creditor' FROM debts WHERE ${stillOwed}`,
			)
			.bind(debtId),
		db
			.prepare(
				`UPDATE debts SET close_reason = NULL, closed_at = NULL, deletion_warned_at = NULL,
				   status = CASE (SELECT type FROM debt_events WHERE debt_id = debts.id
				     AND type IN ('disputed', 'dispute_resolved') ORDER BY id DESC LIMIT 1)
				     WHEN 'disputed' THEN 'disputed' ELSE 'open' END,
				   updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
				 WHERE ${stillOwed}`,
			)
			.bind(debtId),
	];
}

export async function getPayment(db: D1Database, id: string): Promise<PaymentRow> {
	const payment = await db
		.prepare("SELECT * FROM payments WHERE id = ?")
		.bind(id)
		.first<PaymentRow>();
	if (!payment) throw notFound("payment");
	return payment;
}

export async function listPayments(db: D1Database, debtId: string): Promise<PaymentRow[]> {
	const { results } = await db
		.prepare("SELECT * FROM payments WHERE debt_id = ? ORDER BY paid_on, created_at")
		.bind(debtId)
		.all<PaymentRow>();
	return results;
}
