import { countAction } from "../counts.ts";
/**
 * Debts in both directions. Every change is also written to debt_events, the
 * append-only timeline and evidence trail.
 */
import { randomId } from "../crypto.ts";
import type { User } from "../db/users.ts";
import { requireNotBlocked } from "./abuse.ts";
import { issueAccess, type Links } from "./access.ts";
import { commit } from "./commit.ts";
import { isoDate, today } from "./dates.ts";
import { DomainError, notFound } from "./errors.ts";
import { event, type Actor, type EventRow } from "./events.ts";
import { normalizeName } from "./names.ts";
import { formatMoney, isCurrency, moneyView, toMinor } from "./money.ts";

export type Direction = "owed_to_me" | "owed_by_me";
export type DebtStatus = "open" | "disputed" | "settled" | "forgiven" | "written_off";
export type CloseOutcome = "settled" | "forgiven" | "written_off";

export interface DebtRow {
	id: string;
	user_id: string;
	direction: Direction;
	counterparty_name: string;
	amount_minor: number;
	currency: string;
	lent_on: string;
	due_on: string | null;
	note: string | null;
	status: DebtStatus;
	close_reason: string | null;
	closed_at: string | null;
	request_id: string | null;
	/** Set when the other person reports abuse; reminders pause. */
	abuse_reported_at: string | null;
	/** When the user was told this closed debt will be deleted (retention.ts). */
	deletion_warned_at: string | null;
	created_at: string;
	updated_at: string;
}

/** A debt with what has been paid on it (confirmed payments only). */
export interface DebtWithBalance extends DebtRow {
	paid_minor: number;
}

export const OPEN_STATUSES: DebtStatus[] = ["open", "disputed"];

export function balanceMinor(debt: DebtWithBalance): number {
	return debt.amount_minor - debt.paid_minor;
}

/** Debts as `d`, each with paid_minor. */
export const WITH_BALANCE = `SELECT d.*, COALESCE((SELECT SUM(p.converted_minor) FROM payments p
	WHERE p.debt_id = d.id AND p.status = 'confirmed'), 0) AS paid_minor FROM debts d`;

export async function getDebt(
	db: D1Database,
	userId: string,
	debtId: string,
): Promise<DebtWithBalance> {
	const debt = await db
		.prepare(`${WITH_BALANCE} WHERE d.id = ? AND d.user_id = ?`)
		.bind(debtId, userId)
		.first<DebtWithBalance>();
	if (!debt) throw notFound();
	return debt;
}

/** Several of the user's debts, in the order of the ids. */
export async function getDebts(
	db: D1Database,
	userId: string,
	ids: string[],
): Promise<DebtWithBalance[]> {
	const { results } = await db
		.prepare(`${WITH_BALANCE} WHERE d.user_id = ? AND d.id IN (SELECT value FROM json_each(?))`)
		.bind(userId, JSON.stringify(ids))
		.all<DebtWithBalance>();
	const byId = new Map(results.map((debt) => [debt.id, debt]));
	return ids.map((id) => byId.get(id)!);
}

/** For the debt page, which finds a debt by its access row rather than its owner. */
export async function getDebtById(db: D1Database, debtId: string): Promise<DebtWithBalance | null> {
	return db.prepare(`${WITH_BALANCE} WHERE d.id = ?`).bind(debtId).first<DebtWithBalance>();
}

/** How a debt looks to tools (and later the REST API). */
export function debtView(debt: DebtWithBalance, timeZone?: string | null) {
	const balance = balanceMinor(debt);
	const open = OPEN_STATUSES.includes(debt.status);
	return {
		id: debt.id,
		direction: debt.direction,
		counterpartyName: debt.counterparty_name,
		amount: moneyView(debt.amount_minor, debt.currency),
		paid: moneyView(debt.paid_minor, debt.currency),
		balance: moneyView(balance, debt.currency),
		balanceText: formatMoney(balance, debt.currency),
		lentOn: debt.lent_on,
		dueOn: debt.due_on,
		overdue: open && Boolean(debt.due_on && debt.due_on < today(timeZone)),
		note: debt.note,
		status: debt.status,
		closeReason: debt.close_reason,
		closedAt: debt.closed_at,
		hasDebtPage: debt.direction === "owed_to_me",
		createdAt: debt.created_at,
	};
}

function requireOpen(debt: DebtRow): void {
	if (!OPEN_STATUSES.includes(debt.status)) {
		throw new DomainError(`This debt is already ${debt.status.replace("_", " ")}.`);
	}
}

function cleanName(name: string): string {
	const clean = name.trim().replace(/\s+/g, " ");
	if (!clean || clean.length > 60) throw new DomainError("The name must be 1 to 60 characters.");
	return clean;
}

function cleanNote(note: string | undefined | null): string | null {
	const clean = note?.trim() ?? "";
	if (clean.length > 280) throw new DomainError("The note can be 280 characters at most.");
	return clean || null;
}

export interface CreateDebtInput {
	direction: Direction;
	counterpartyName: string;
	amount: string;
	currency?: string;
	lentOn?: string;
	dueOn?: string;
	note?: string;
	/** Makes retries safe: a second call with the same id returns the first debt. */
	requestId?: string;
	/** Records it even if a debt just like it was recorded minutes ago. */
	confirmDuplicate?: boolean;
}

/** For a requestId that was used before with other details: nothing is recorded. */
export function requestIdReused(what: string): DomainError {
	return new DomainError(
		`This requestId was already used for ${what}, so nothing was recorded. If this is a different action, call again with a new requestId.`,
	);
}

/** How far back a near-identical record counts as a likely repeat. */
export const REPEAT_WINDOW = "-10 minutes";

/** A debt that a new one may be repeating. Takes the user, direction, amount, currency and REPEAT_WINDOW. */
const LIKELY_REPEAT = `d.user_id = ? AND d.direction = ? AND d.amount_minor = ? AND d.currency = ?
	AND d.created_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now', ?)`;

/** Checks a new debt's details. */
function parseDebt(user: User, input: CreateDebtInput) {
	const currency = (input.currency ?? user.home_currency ?? "").toUpperCase();
	if (!currency) {
		throw new DomainError("Which currency? The account has no home currency yet.");
	}
	if (!isCurrency(currency)) throw new DomainError(`${currency} isn't an ISO 4217 currency code.`);
	const amountMinor = toMinor(input.amount, currency);
	const day = today(user.timezone);
	const lentOn = input.lentOn ? isoDate(input.lentOn, "lent date") : day;
	if (lentOn > day) {
		throw new DomainError(
			`The lent date ${lentOn} is in the future; today is ${day}. Check the date with the user.`,
		);
	}
	const dueOn = input.dueOn ? isoDate(input.dueOn, "due date") : null;
	if (dueOn && dueOn < lentOn) throw new DomainError("The due date is before the lent date.");
	return {
		direction: input.direction,
		name: cleanName(input.counterpartyName),
		amountMinor,
		currency,
		lentOn,
		dueOn,
		note: cleanNote(input.note),
		requestId: input.requestId,
		confirmDuplicate: input.confirmDuplicate,
	};
}
type NewDebt = ReturnType<typeof parseDebt>;

/** The debt an earlier call with this requestId recorded. */
async function findEarlier(db: D1Database, user: User, wanted: NewDebt) {
	if (!wanted.requestId) return null;
	const debt = await db
		.prepare(`${WITH_BALANCE} WHERE d.user_id = ? AND d.request_id = ?`)
		.bind(user.id, wanted.requestId)
		.first<DebtWithBalance>();
	if (!debt) return null;
	// The total may have changed since, so compare with the amount first recorded.
	const created = await db
		.prepare("SELECT payload FROM debt_events WHERE debt_id = ? AND type = 'created'")
		.bind(debt.id)
		.first<{ payload: string }>();
	const original = created
		? (JSON.parse(created.payload) as { amountMinor: number }).amountMinor
		: debt.amount_minor;
	if (
		original !== wanted.amountMinor ||
		debt.currency !== wanted.currency ||
		debt.direction !== wanted.direction ||
		normalizeName(debt.counterparty_name) !== normalizeName(wanted.name)
	) {
		throw requestIdReused(
			`a debt with ${debt.counterparty_name} (${formatMoney(original, debt.currency)})`,
		);
	}
	return debt;
}

function insertDebt(db: D1Database, user: User, id: string, debt: NewDebt): D1PreparedStatement[] {
	const likelyRepeat = [user.id, debt.direction, debt.amountMinor, debt.currency, REPEAT_WINDOW];
	return [
		db
			.prepare(
				`INSERT INTO debts (id, user_id, direction, counterparty_name, amount_minor, currency,
				   lent_on, due_on, note, request_id)
				 VALUES (?, ?, ?, ?, ?, ${
						debt.confirmDuplicate
							? "?"
							: // Another request may have recorded the same debt since the check for repeats. The
								// missing currency makes the database refuse it; commit.ts has the message.
								`CASE WHEN EXISTS (SELECT 1 FROM debts d WHERE ${LIKELY_REPEAT}
									AND d.counterparty_name = ? COLLATE NOCASE) THEN NULL ELSE ? END`
					}, ?, ?, ?, ?)`,
			)
			.bind(
				id,
				user.id,
				debt.direction,
				debt.name,
				debt.amountMinor,
				...(debt.confirmDuplicate ? [] : [...likelyRepeat, debt.name]),
				debt.currency,
				debt.lentOn,
				debt.dueOn,
				debt.note,
				debt.requestId ?? null,
			),
		event(db, id, "created", "creditor", {
			direction: debt.direction,
			amountMinor: debt.amountMinor,
			currency: debt.currency,
			lentOn: debt.lentOn,
			dueOn: debt.dueOn,
		}),
	];
}

export interface CreatedDebt {
	debt: DebtWithBalance;
	/** The new page's link and code: only now, and only for money owed to the user. */
	access: { url: string; code: string } | null;
	/** An earlier call with the same requestId recorded it. Its code can't be shown again. */
	repeated: boolean;
}

/** Records debts together: all of them, or none. */
export async function createDebts(
	db: D1Database,
	user: User,
	inputs: CreateDebtInput[],
	links: Links,
): Promise<CreatedDebt[]> {
	const wanted = inputs.map((input) => parseDebt(user, input));
	/** A retry finds every debt of the earlier call, because they were recorded together. */
	const recorded = async () => {
		const debts = await Promise.all(wanted.map((debt) => findEarlier(db, user, debt)));
		const found = debts.filter((debt) => debt !== null);
		if (!found.length) return null;
		if (found.length < wanted.length) throw requestIdReused("something else");
		return found.map((debt) => ({ debt, access: null, repeated: true }));
	};
	const earlier = await recorded();
	if (earlier) return earlier;
	// Debts the user owes have no page, so nobody else is affected by them.
	if (wanted.some((debt) => debt.direction === "owed_to_me")) await requireNotBlocked(db, user);
	const { results: recent } = await db
		.prepare(
			`${WITH_BALANCE} WHERE d.user_id = ? AND d.created_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now', ?)`,
		)
		.bind(user.id, REPEAT_WINDOW)
		.all<DebtWithBalance>();
	for (const debt of wanted.filter((d) => !d.confirmDuplicate)) {
		const same = recent.find(
			(d) =>
				d.direction === debt.direction &&
				d.amount_minor === debt.amountMinor &&
				d.currency === debt.currency &&
				normalizeName(d.counterparty_name) === normalizeName(debt.name),
		);
		if (same) {
			throw new DomainError(
				`This looks like a repeat: the same debt (${debt.name}, ${formatMoney(debt.amountMinor, debt.currency)}) was recorded a few minutes ago with debtId ${same.id}. If the user means a separate, second debt, call again with confirmDuplicate: true. Otherwise there's nothing to do.`,
			);
		}
	}
	const statements: D1PreparedStatement[] = [];
	const made: { id: string; access: CreatedDebt["access"] }[] = [];
	for (const debt of wanted) {
		const id = randomId();
		statements.push(...insertDebt(db, user, id, debt));
		// Only money owed to the user gets a page to share; the user's own debts stay private.
		let access: CreatedDebt["access"] = null;
		if (debt.direction === "owed_to_me") {
			const issued = await issueAccess(db, id, links);
			statements.push(issued.statement);
			access = { url: issued.url, code: issued.code };
		}
		made.push({ id, access });
	}
	try {
		await commit(db, statements);
	} catch (error) {
		// The same call may have been recorded by another request a moment ago.
		const already = await recorded();
		if (already) return already;
		throw error;
	}
	countAction("debt_recorded", made.length);
	const debts = await getDebts(
		db,
		user.id,
		made.map((m) => m.id),
	);
	return made.map(({ access }, i) => ({ debt: debts[i]!, access, repeated: false }));
}

export async function createDebt(db: D1Database, user: User, input: CreateDebtInput, links: Links) {
	const [created] = await createDebts(db, user, [input], links);
	return created!;
}

export interface ListDebtsInput {
	status?: "open" | "closed" | "all";
	direction?: Direction;
	counterpartyName?: string;
	currency?: string;
}

/** Every debt that matches: totals and name lookups are wrong if some are left out. */
export async function listDebts(
	db: D1Database,
	userId: string,
	filter: ListDebtsInput = {},
): Promise<DebtWithBalance[]> {
	const where = ["d.user_id = ?"];
	const values: unknown[] = [userId];
	const status = filter.status ?? "open";
	if (status === "open") where.push("d.status IN ('open', 'disputed')");
	if (status === "closed") where.push("d.status NOT IN ('open', 'disputed')");
	if (filter.direction) {
		where.push("d.direction = ?");
		values.push(filter.direction);
	}
	if (filter.counterpartyName) {
		where.push("d.counterparty_name LIKE ? ESCAPE '\\'");
		values.push(`%${filter.counterpartyName.trim().replace(/[\\%_]/g, "\\$&")}%`);
	}
	if (filter.currency) {
		where.push("d.currency = ?");
		values.push(filter.currency.toUpperCase());
	}
	const { results } = await db
		.prepare(
			`${WITH_BALANCE} WHERE ${where.join(" AND ")} ORDER BY d.due_on IS NULL, d.due_on, d.created_at, d.id`,
		)
		.bind(...values)
		.all<DebtWithBalance>();
	return results;
}

export interface UpdateDebtInput {
	counterpartyName?: string;
	note?: string;
	dueOn?: string | null;
	/** More money lent on the same debt. */
	addAmount?: { amount: string; on?: string; reason?: string };
	/** A corrected total, for mistakes. Needs a reason. */
	correctTotal?: { amount: string; reason: string };
	/** Makes retries of addAmount safe: a second call with the same id changes nothing. */
	requestId?: string;
}

export async function updateDebt(
	db: D1Database,
	user: User,
	debtId: string,
	input: UpdateDebtInput,
): Promise<DebtWithBalance> {
	const debt = await getDebt(db, user.id, debtId);
	const addedMinor = input.addAmount ? toMinor(input.addAmount.amount, debt.currency) : 0;
	/** Whether an earlier call with this requestId already added the money. */
	const alreadyAdded = async () => {
		if (!input.requestId || !addedMinor) return false;
		const earlier = await db
			.prepare("SELECT payload FROM debt_events WHERE debt_id = ? AND request_id = ?")
			.bind(debt.id, input.requestId)
			.first<{ payload: string }>();
		if (!earlier) return false;
		const { amountMinor } = JSON.parse(earlier.payload) as { amountMinor: number };
		if (amountMinor !== addedMinor) {
			throw requestIdReused(`adding ${formatMoney(amountMinor, debt.currency)}`);
		}
		return true;
	};
	if (await alreadyAdded()) return debt;
	requireOpen(debt);
	const set: string[] = [];
	const values: unknown[] = [];
	const changes: Record<string, unknown> = {};
	const statements: D1PreparedStatement[] = [];

	if (input.counterpartyName !== undefined) {
		set.push("counterparty_name = ?");
		values.push((changes.counterpartyName = cleanName(input.counterpartyName)));
	}
	if (input.note !== undefined) {
		set.push("note = ?");
		values.push((changes.note = cleanNote(input.note)));
	}
	if (input.dueOn !== undefined) {
		const dueOn = input.dueOn ? isoDate(input.dueOn, "due date") : null;
		if (dueOn && dueOn < debt.lent_on)
			throw new DomainError("The due date is before the lent date.");
		set.push("due_on = ?");
		values.push((changes.dueOn = dueOn));
	}
	const total = debt.amount_minor + addedMinor;
	if (input.addAmount) {
		const on = input.addAmount.on ? isoDate(input.addAmount.on) : today(user.timezone);
		const details = { amountMinor: addedMinor, on, reason: cleanNote(input.addAmount.reason) };
		statements.push(event(db, debt.id, "amount_added", "creditor", details, input.requestId));
		if (!input.correctTotal) {
			// Added to whatever the total is by then, so additions at the same moment both count.
			set.push("amount_minor = amount_minor + ?");
			values.push(addedMinor);
		}
	}
	if (input.correctTotal) {
		const reason = cleanNote(input.correctTotal.reason);
		if (!reason) throw new DomainError("A correction needs a reason, which the other person sees.");
		const corrected = toMinor(input.correctTotal.amount, debt.currency);
		if (corrected < debt.paid_minor) {
			throw new DomainError(
				`The total can't be less than what's already been paid (${formatMoney(debt.paid_minor, debt.currency)}).`,
			);
		}
		statements.push(
			event(db, debt.id, "amount_corrected", "creditor", {
				fromMinor: total,
				toMinor: corrected,
				reason,
			}),
		);
		// Corrects the total the user saw. If it changed since, NULL makes the write fail (commit.ts).
		set.push("amount_minor = CASE WHEN amount_minor = ? THEN ? END");
		values.push(debt.amount_minor, corrected);
	}
	if (Object.keys(changes).length) {
		statements.push(event(db, debt.id, "details_updated", "creditor", changes));
	}
	if (!set.length && !statements.length) return debt;
	if (set.length) {
		statements.unshift(
			db
				.prepare(
					`UPDATE debts SET ${set.join(", ")}, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?`,
				)
				.bind(...values, debt.id),
		);
	}
	// A total corrected to what's already been paid leaves nothing to pay.
	if (input.correctTotal) statements.push(...settleIfPaid(db, debt.id, "creditor"));
	try {
		await commit(db, statements);
	} catch (error) {
		if (!(await alreadyAdded())) throw error;
	}
	return getDebt(db, user.id, debt.id);
}

export async function closeDebt(
	db: D1Database,
	userId: string,
	debtId: string,
	outcome: CloseOutcome,
	reason?: string,
): Promise<DebtWithBalance> {
	const debt = await getDebt(db, userId, debtId);
	requireOpen(debt);
	const note = cleanNote(reason);
	await commit(db, [
		closeStatement(db, debt.id, outcome, note),
		event(db, debt.id, "closed", "creditor", { outcome, reason: note }),
	]);
	return getDebt(db, userId, debt.id);
}

export function closeStatement(
	db: D1Database,
	debtId: string,
	outcome: CloseOutcome,
	reason: string | null,
): D1PreparedStatement {
	return db
		.prepare(
			`UPDATE debts SET status = ?, close_reason = ?,
			   closed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
			   updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
			 WHERE id = ?`,
		)
		.bind(outcome, reason, debtId);
}

/**
 * Statements that settle the debt if it's now paid in full. They run after the
 * payment or corrected total is saved and read the stored amounts, so payments that arrive at the
 * same moment settle it together.
 */
export function settleIfPaid(db: D1Database, debtId: string, actor: Actor): D1PreparedStatement[] {
	const paidInFull = `id = ? AND status IN ('open', 'disputed') AND amount_minor <=
		(SELECT SUM(converted_minor) FROM payments WHERE debt_id = debts.id AND status = 'confirmed')`;
	return [
		// The event first: once the debt is closed, the condition no longer holds.
		db
			.prepare(
				`INSERT INTO debt_events (debt_id, type, actor, payload)
				 SELECT id, 'closed', ?, ? FROM debts WHERE ${paidInFull}`,
			)
			.bind(actor, JSON.stringify({ outcome: "settled", reason: "Paid in full" }), debtId),
		db
			.prepare(
				`UPDATE debts SET status = 'settled', close_reason = 'Paid in full',
				   closed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
				   updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
				 WHERE ${paidInFull}`,
			)
			.bind(debtId),
	];
}

/** A new link and code for the debt page, if the old ones leaked. The old link stops working. */
export async function regenerateAccess(
	db: D1Database,
	userId: string,
	debtId: string,
	links: Links,
) {
	const debt = await getDebt(db, userId, debtId);
	if (debt.direction !== "owed_to_me") {
		throw new DomainError("Only money owed to you has a debt page to share.");
	}
	const issued = await issueAccess(db, debt.id, links);
	await db.batch([issued.statement, event(db, debt.id, "access_regenerated", "creditor", {})]);
	return { url: issued.url, code: issued.code };
}

export async function listEvents(db: D1Database, debtId: string): Promise<EventRow[]> {
	const { results } = await db
		.prepare("SELECT * FROM debt_events WHERE debt_id = ? ORDER BY id")
		.bind(debtId)
		.all<EventRow>();
	return results;
}
