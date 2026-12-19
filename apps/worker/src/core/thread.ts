/**
 * What the two people say to each other about a debt: the debtor's
 * acknowledgment, disputes, payment plans, messages and abuse reports, and the
 * creditor's replies. Indebtio records both sides and never decides who is right.
 */
import { commit } from "./commit.ts";
import { randomId } from "../crypto.ts";
import { addInterval, isoDate, today } from "./dates.ts";
import {
	balanceMinor,
	getDebt,
	OPEN_STATUSES,
	REPEAT_WINDOW,
	WITH_BALANCE,
	type DebtWithBalance,
} from "./debts.ts";
import { DomainError, notFound } from "./errors.ts";
import { event } from "./events.ts";
import { formatMoney, moneyView, toMinor } from "./money.ts";
import type { PaymentRow } from "./payments.ts";

export interface MessageRow {
	id: string;
	debt_id: string;
	author: "creditor" | "debtor";
	kind: "message" | "dispute" | "plan";
	body: string;
	created_at: string;
}

export type PlanInterval = "weekly" | "every_2_weeks" | "monthly";

export interface PlanRow {
	id: string;
	debt_id: string;
	installment_minor: number;
	interval: PlanInterval;
	start_on: string;
	status: "proposed" | "accepted" | "declined" | "withdrawn";
	created_at: string;
	decided_at: string | null;
}

/** What working out installments needs to know about a payment. */
export type CountedPayment = Pick<PaymentRow, "status" | "decided_at" | "converted_minor">;

/** The longest plan accepted, in installments. */
const MAX_INSTALLMENTS = 120;

function requireOpen(debt: DebtWithBalance): void {
	if (debt.direction !== "owed_to_me") throw notFound();
	if (!OPEN_STATUSES.includes(debt.status)) {
		throw new DomainError(`This debt is already ${debt.status.replace("_", " ")}.`);
	}
}

function text(value: string, label: string, max = 1000): string {
	const clean = value.trim();
	if (!clean) throw new DomainError(`Write a ${label} first.`);
	if (clean.length > max) throw new DomainError(`The ${label} can be ${max} characters at most.`);
	return clean;
}

function message(
	db: D1Database,
	debtId: string,
	author: MessageRow["author"],
	kind: MessageRow["kind"],
	body: string,
) {
	return db
		.prepare("INSERT INTO messages (id, debt_id, author, kind, body) VALUES (?, ?, ?, ?, ?)")
		.bind(randomId(), debtId, author, kind, body);
}

// ---------------------------------------------------------------------------
// The debtor, on the debt page
// ---------------------------------------------------------------------------

/**
 * The debtor confirms they owe the current balance, under their full name.
 * Recorded as evidence: the name, the time, the amount and the exact wording.
 * If the balance isn't the one they saw, nothing is recorded.
 */
export async function acknowledge(
	db: D1Database,
	debt: DebtWithBalance,
	fullName: string,
	wording: string,
	/** The balance on the page they ticked the box on. */
	seenMinor: number,
) {
	requireOpen(debt);
	const name = text(fullName, "full name", 120);
	if (!name.includes(" ")) throw new DomainError("Write your full name, first and last.");
	const payload = { fullName: name, balanceMinor: seenMinor, currency: debt.currency, wording };
	const recorded =
		seenMinor === balanceMinor(debt) &&
		// Checked again as it's saved: the debt may change after it was read.
		(await db
			.prepare(
				`INSERT INTO debt_events (debt_id, type, actor, payload)
				 SELECT id, 'acknowledged', 'debtor', ?1 FROM (${WITH_BALANCE} WHERE d.id = ?2)
				 WHERE amount_minor - paid_minor = ?3 AND status IN ('open', 'disputed') RETURNING id`,
			)
			.bind(JSON.stringify(payload), debt.id, seenMinor)
			.first());
	if (!recorded) {
		throw new DomainError(
			"The amount changed while this page was open, so nothing was confirmed. Check the amount now, then confirm again if it's right.",
		);
	}
}

export async function dispute(
	db: D1Database,
	debt: DebtWithBalance,
	reason: string,
	disputedAmount?: string,
) {
	requireOpen(debt);
	const body = text(reason, "reason");
	const amountMinor = disputedAmount?.trim() ? toMinor(disputedAmount, debt.currency) : null;
	if (amountMinor && amountMinor > balanceMinor(debt)) {
		throw new DomainError("The disputed amount is more than the balance.");
	}
	await commit(db, [
		db
			.prepare(
				"UPDATE debts SET status = 'disputed', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?",
			)
			.bind(debt.id),
		message(db, debt.id, "debtor", "dispute", body),
		event(db, debt.id, "disputed", "debtor", { reason: body, amountMinor }),
	]);
}

export async function proposePlan(
	db: D1Database,
	debt: DebtWithBalance,
	input: { installment: string; interval: PlanInterval; startOn: string },
) {
	requireOpen(debt);
	const installmentMinor = toMinor(input.installment, debt.currency);
	const startOn = isoDate(input.startOn, "start date");
	if (startOn < today()) throw new DomainError("The first payment can't be in the past.");
	const balance = balanceMinor(debt);
	if (installmentMinor > balance) {
		throw new DomainError(
			"Each payment is more than the balance. Report a single payment instead.",
		);
	}
	if (Math.ceil(balance / installmentMinor) > MAX_INSTALLMENTS) {
		throw new DomainError(
			`That would take more than ${MAX_INSTALLMENTS} payments. Choose a larger amount.`,
		);
	}
	const id = randomId();
	const summary = `${formatMoney(installmentMinor, debt.currency)} ${input.interval.replaceAll("_", " ")} from ${startOn}`;
	await db.batch([
		// One open proposal at a time: a new one replaces the last.
		db
			.prepare(
				"UPDATE payment_plans SET status = 'withdrawn' WHERE debt_id = ? AND status = 'proposed'",
			)
			.bind(debt.id),
		db
			.prepare(
				"INSERT INTO payment_plans (id, debt_id, installment_minor, interval, start_on) VALUES (?, ?, ?, ?, ?)",
			)
			.bind(id, debt.id, installmentMinor, input.interval, startOn),
		message(db, debt.id, "debtor", "plan", summary),
		event(db, debt.id, "plan_proposed", "debtor", {
			planId: id,
			installmentMinor,
			interval: input.interval,
			startOn,
		}),
	]);
}

export async function debtorMessage(db: D1Database, debt: DebtWithBalance, body: string) {
	if (debt.direction !== "owed_to_me") throw notFound();
	const clean = text(body, "message");
	await db.batch([
		message(db, debt.id, "debtor", "message", clean),
		event(db, debt.id, "message", "debtor", { length: clean.length }),
	]);
}

/** Flags the debt for the operator (abuse.ts). Its reminders pause until it's reviewed. */
export async function reportAbuse(db: D1Database, debt: DebtWithBalance, reason: string) {
	if (debt.direction !== "owed_to_me") throw notFound();
	await db.batch([
		db
			.prepare(
				"UPDATE debts SET abuse_reported_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), abuse_reviewed_at = NULL WHERE id = ?",
			)
			.bind(debt.id),
		event(db, debt.id, "abuse_report", "debtor", { reason: text(reason, "reason") }),
	]);
}

// ---------------------------------------------------------------------------
// The creditor, through the assistant
// ---------------------------------------------------------------------------

export interface ReplyInput {
	message?: string;
	/** Accept or decline the debtor's latest proposed plan. */
	plan?: "accept" | "decline";
	/** The plan the user saw. The other person can replace a proposal at any time. */
	planId?: string;
	/** End a dispute once you've agreed; reminders can resume. */
	resolveDispute?: boolean;
	/** Sends the message even if the same text was just sent. */
	confirmDuplicate?: boolean;
}

export async function replyToDebtor(
	db: D1Database,
	userId: string,
	debtId: string,
	input: ReplyInput,
) {
	const debt = await getDebt(db, userId, debtId);
	requireOpen(debt);
	const statements: D1PreparedStatement[] = [];
	if (input.message !== undefined) {
		const body = text(input.message, "message");
		if (!input.confirmDuplicate) {
			const same = await db
				.prepare(
					`SELECT id FROM messages WHERE debt_id = ? AND author = 'creditor' AND body = ?
					   AND created_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now', ?)`,
				)
				.bind(debt.id, body, REPEAT_WINDOW)
				.first();
			if (same) {
				throw new DomainError(
					"This exact message was already sent on this debt a few minutes ago, so it wasn't sent again. If the user really wants it twice, call again with confirmDuplicate: true.",
				);
			}
		}
		statements.push(
			message(db, debt.id, "creditor", "message", body),
			event(db, debt.id, "message", "creditor", { length: body.length }),
		);
	}
	if (input.plan) {
		const plan = await db
			.prepare("SELECT * FROM payment_plans WHERE debt_id = ? AND status = 'proposed'")
			.bind(debt.id)
			.first<PlanRow>();
		if (!plan) throw new DomainError("There's no proposed plan to answer.");
		if (plan.id !== input.planId) {
			throw new DomainError(
				`${input.planId ? "The other person changed their plan, so nothing was answered" : "Nothing was answered yet"}. The plan now is ${formatMoney(plan.installment_minor, debt.currency)} ${plan.interval.replaceAll("_", " ")} from ${plan.start_on}. Show it to the user, then call again with planId ${plan.id}.`,
			);
		}
		const accepted = input.plan === "accept";
		if (accepted) {
			// An accepted plan replaces any earlier one.
			statements.push(
				db
					.prepare(
						"UPDATE payment_plans SET status = 'withdrawn' WHERE debt_id = ? AND status = 'accepted'",
					)
					.bind(debt.id),
			);
		}
		statements.push(
			db
				.prepare(
					// If it was replaced or answered a moment ago, NULL makes the write fail (commit.ts).
					"UPDATE payment_plans SET status = CASE WHEN status = 'proposed' THEN ? END, decided_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?",
				)
				.bind(accepted ? "accepted" : "declined", plan.id),
			event(db, debt.id, accepted ? "plan_accepted" : "plan_declined", "creditor", {
				planId: plan.id,
			}),
		);
	}
	if (input.resolveDispute) {
		if (debt.status !== "disputed") throw new DomainError("This debt isn't disputed.");
		statements.push(
			db
				.prepare(
					"UPDATE debts SET status = 'open', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?",
				)
				.bind(debt.id),
			event(db, debt.id, "dispute_resolved", "creditor", {}),
		);
	}
	if (!statements.length)
		throw new DomainError("Nothing to send: add a message, a plan answer or resolveDispute.");
	await commit(db, statements);
	return getDebt(db, userId, debt.id);
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

export async function listMessages(db: D1Database, debtId: string): Promise<MessageRow[]> {
	const { results } = await db
		.prepare("SELECT * FROM messages WHERE debt_id = ? ORDER BY created_at, rowid")
		.bind(debtId)
		.all<MessageRow>();
	return results;
}

export async function listPlans(db: D1Database, debtId: string): Promise<PlanRow[]> {
	const { results } = await db
		.prepare("SELECT * FROM payment_plans WHERE debt_id = ? ORDER BY created_at, rowid")
		.bind(debtId)
		.all<PlanRow>();
	return results;
}

export function messageView(row: MessageRow) {
	return { from: row.author, kind: row.kind, text: row.body, at: row.created_at };
}

export type InstallmentStatus = "paid" | "partly_paid" | "due" | "overdue";

/**
 * The installments of an accepted plan, matched to confirmed payments in order.
 * Derived, not stored: they always agree with the payments.
 */
export function installments(
	plan: PlanRow,
	debt: Pick<DebtWithBalance, "amount_minor" | "paid_minor">,
	payments: CountedPayment[],
	on = today(),
) {
	const decidedAt = plan.decided_at ?? plan.created_at;
	const confirmed = payments.filter((p) => p.status === "confirmed");
	// The plan covers what was left when it was accepted.
	const paidBefore = confirmed
		.filter((p) => p.decided_at && p.decided_at < decidedAt)
		.reduce((sum, p) => sum + p.converted_minor, 0);
	let remaining = debt.amount_minor - paidBefore;
	let paidSince = debt.paid_minor - paidBefore;
	const list = [];
	for (let i = 0; remaining > 0 && i < MAX_INSTALLMENTS; i++) {
		const amount = Math.min(plan.installment_minor, remaining);
		const dueOn =
			plan.interval === "monthly"
				? addInterval(plan.start_on, "month", i)
				: addInterval(plan.start_on, "day", i * (plan.interval === "weekly" ? 7 : 14));
		const paid = Math.max(0, Math.min(amount, paidSince));
		paidSince -= paid;
		remaining -= amount;
		const status: InstallmentStatus =
			paid >= amount ? "paid" : paid > 0 ? "partly_paid" : dueOn < on ? "overdue" : "due";
		list.push({ dueOn, amountMinor: amount, paidMinor: paid, status });
	}
	return list;
}

export function planView(plan: PlanRow, debt: DebtWithBalance, payments: PaymentRow[]) {
	return {
		id: plan.id,
		status: plan.status,
		installment: moneyView(plan.installment_minor, debt.currency),
		interval: plan.interval,
		startOn: plan.start_on,
		proposedAt: plan.created_at,
		decidedAt: plan.decided_at,
		installments:
			plan.status === "accepted"
				? installments(plan, debt, payments).map((i) => ({
						dueOn: i.dueOn,
						amount: moneyView(i.amountMinor, debt.currency).amount,
						paid: moneyView(i.paidMinor, debt.currency).amount,
						status: i.status,
					}))
				: undefined,
	};
}
