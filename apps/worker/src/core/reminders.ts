/**
 * Reminders. Indebtio never contacts the other person: when a reminder comes
 * due it tells the user (push notification, briefing), and the user sends the
 * drafted message from their own chat app, then marks it sent.
 *
 * Server-enforced limits, whatever the assistant asks for:
 * - at most one nudge per debt every 7 days, and one active reminder per debt;
 * - only between 08:00 and 21:00 in the user's timezone;
 * - paused while the debt is disputed or reported for abuse, ended when it closes.
 */
import { randomId } from "../crypto.ts";
import type { User } from "../db/users.ts";
import { readLink, type Links } from "./access.ts";
import { addInterval, clockTime, isoDate, localDateTime, today, zonedInstant } from "./dates.ts";
import { balanceMinor, getDebt, OPEN_STATUSES, type DebtWithBalance } from "./debts.ts";
import { DomainError, notFound } from "./errors.ts";
import { formatMoney } from "./money.ts";
import type { PushMessage } from "./push.ts";

export const CAP_DAYS = 7;
const EARLIEST = "08:00";
const LATEST = "21:00";

export interface ReminderRow {
	id: string;
	debt_id: string;
	user_id: string;
	message: string;
	first_on: string;
	time_local: string;
	repeat_unit: "day" | "month" | null;
	repeat_every: number | null;
	stop_after: number | null;
	occurrence: number;
	next_at: string | null;
	status: "active" | "ended" | "cancelled";
	created_at: string;
	updated_at: string;
}

export interface NudgeRow {
	id: string;
	reminder_id: string;
	debt_id: string;
	due_at: string;
	status: "due" | "sent" | "missed";
	sent_at: string | null;
}

/** How often, as the assistant says it. */
export type Repeat =
	| { every: "week" }
	| { every: "month"; count?: number }
	| { every: "days"; count: number };

export interface ReminderInput {
	message?: string;
	/** The first (or, when changing, the next) date. */
	on?: string;
	time?: string;
	/** null makes it a one-off. */
	repeat?: Repeat | null;
	/** Stop after this many nudges; null for until paid. */
	stopAfter?: number | null;
}

const NOW = () => new Date();
const iso = (d: Date) => d.toISOString();

function requireTimeZone(user: User): string {
	if (!user.timezone) {
		throw new DomainError(
			"Reminders go off at a time of day where the user lives, so the account needs a timezone first. Ask the user and save it with update_account.",
		);
	}
	return user.timezone;
}

function parseRepeat(repeat: Repeat | null | undefined) {
	if (!repeat) return { unit: null, every: null };
	if (repeat.every === "week") return { unit: "day" as const, every: 7 };
	if (repeat.every === "month") return { unit: "month" as const, every: repeat.count ?? 1 };
	if (!Number.isInteger(repeat.count) || repeat.count < CAP_DAYS) {
		throw new DomainError(
			`Indebtio sends at most one reminder per debt every ${CAP_DAYS} days, so a repeat needs ${CAP_DAYS} or more days.`,
		);
	}
	return { unit: "day" as const, every: repeat.count };
}

function parseTime(time: string | undefined): string {
	const clock = clockTime(time ?? "09:00");
	if (clock < EARLIEST || clock > LATEST) {
		throw new DomainError(
			`Reminders only go off between ${EARLIEST} and ${LATEST}, so nobody is nudged at night. Choose a time in between.`,
		);
	}
	return clock;
}

function parseMessage(message: string, debt: DebtWithBalance): string {
	const clean = message.trim();
	if (!clean) throw new DomainError("Write the reminder message first.");
	if (clean.length > 1000) throw new DomainError("The message can be 1000 characters at most.");
	if (debt.direction === "owed_to_me" && !clean.includes("{link}")) {
		throw new DomainError(
			"Put {link} in the message where the debt page link should go. It's filled in when the reminder comes due.",
		);
	}
	if (debt.direction === "owed_by_me" && clean.includes("{link}")) {
		throw new DomainError(
			"This is money the user owes, so there's no debt page and no {link}. The message is a note for the user.",
		);
	}
	return clean;
}

/** The date of occurrence `k` (0 = the first), or null when a one-off is used up. */
function occurrenceDate(
	r: Pick<ReminderRow, "first_on" | "repeat_unit" | "repeat_every">,
	k: number,
) {
	if (!r.repeat_unit || !r.repeat_every) return k === 0 ? r.first_on : null;
	return addInterval(r.first_on, r.repeat_unit, k * r.repeat_every);
}

async function lastNudge(db: D1Database, debtId: string): Promise<string | null> {
	const row = await db
		.prepare("SELECT MAX(due_at) AS at FROM nudges WHERE debt_id = ?")
		.bind(debtId)
		.first<{ at: string | null }>();
	return row?.at ?? null;
}

/** The earliest instant the 7-day cap allows a nudge on this debt, or null if any time. */
async function capAllows(db: D1Database, debtId: string): Promise<Date | null> {
	const last = await lastNudge(db, debtId);
	return last ? new Date(Date.parse(last) + CAP_DAYS * 86_400_000) : null;
}

function describeWhen(instant: string, timeZone: string): string {
	const { date, time } = localDateTime(new Date(instant), timeZone);
	return `${date} at ${time}`;
}

export async function scheduleReminder(
	db: D1Database,
	user: User,
	debt: DebtWithBalance,
	input: ReminderInput & { message: string; on: string },
	now = NOW(),
): Promise<ReminderRow> {
	const timeZone = requireTimeZone(user);
	if (!OPEN_STATUSES.includes(debt.status)) {
		throw new DomainError(`This debt is already ${debt.status.replace("_", " ")}.`);
	}
	const existing = await activeReminder(db, debt.id);
	if (existing) {
		throw new DomainError(
			`This debt already has a reminder (reminderId ${existing.id}, next ${existing.next_at ? describeWhen(existing.next_at, timeZone) : "not set"}). Change it with update_reminder, or cancel it there first.`,
		);
	}
	const message = parseMessage(input.message, debt);
	const time = parseTime(input.time);
	const { unit, every } = parseRepeat(input.repeat);
	const firstOn = isoDate(input.on, "reminder date");
	const stopAfter = parseStop(input.stopAfter);
	const nextAt = await firstInstant(db, debt.id, firstOn, time, timeZone, now);
	const id = randomId();
	await db
		.prepare(
			`INSERT INTO reminders (id, debt_id, user_id, message, first_on, time_local, repeat_unit,
			   repeat_every, stop_after, next_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		)
		.bind(id, debt.id, user.id, message, firstOn, time, unit, every, stopAfter, nextAt)
		.run();
	return getReminder(db, user.id, id);
}

function parseStop(stopAfter: number | null | undefined): number | null {
	if (stopAfter == null) return null;
	if (!Number.isInteger(stopAfter) || stopAfter < 1 || stopAfter > 100) {
		throw new DomainError("stopAfter must be a whole number from 1 to 100.");
	}
	return stopAfter;
}

/** Checks a first date and time against now and the cap, and returns it as an instant. */
async function firstInstant(
	db: D1Database,
	debtId: string,
	date: string,
	time: string,
	timeZone: string,
	now: Date,
): Promise<string> {
	const day = localDateTime(now, timeZone).date;
	if (date < day) throw new DomainError(`The reminder date ${date} has passed; today is ${day}.`);
	const at = zonedInstant(date, time, timeZone);
	if (Date.parse(at) <= now.getTime()) {
		throw new DomainError(
			`${time} has already passed today (${day}). Choose a later time or another day.`,
		);
	}
	const allowed = await capAllows(db, debtId);
	if (allowed && Date.parse(at) < allowed.getTime()) {
		const earliest = localDateTime(allowed, timeZone);
		throw new DomainError(
			`Indebtio sends at most one reminder per debt every ${CAP_DAYS} days. The last one was due less than ${CAP_DAYS} days before that, so the earliest is ${earliest.date} after ${earliest.time}.`,
		);
	}
	return at;
}

export async function activeReminder(db: D1Database, debtId: string): Promise<ReminderRow | null> {
	return db
		.prepare("SELECT * FROM reminders WHERE debt_id = ? AND status = 'active'")
		.bind(debtId)
		.first<ReminderRow>();
}

export async function getReminder(
	db: D1Database,
	userId: string,
	id: string,
): Promise<ReminderRow> {
	const row = await db
		.prepare("SELECT * FROM reminders WHERE id = ? AND user_id = ?")
		.bind(id, userId)
		.first<ReminderRow>();
	if (!row) throw notFound("reminder");
	return row;
}

/** Changes or cancels a reminder. A new date, time or repeat starts the schedule again from that date. */
export async function updateReminder(
	db: D1Database,
	user: User,
	reminder: ReminderRow,
	input: ReminderInput & { cancel?: boolean },
	now = NOW(),
): Promise<ReminderRow> {
	if (reminder.status !== "active") throw new DomainError(`This reminder has ${reminder.status}.`);
	if (input.cancel) {
		await db
			.prepare(
				"UPDATE reminders SET status = 'cancelled', next_at = NULL, updated_at = ? WHERE id = ?",
			)
			.bind(iso(now), reminder.id)
			.run();
		return getReminder(db, user.id, reminder.id);
	}
	const timeZone = requireTimeZone(user);
	const debt = await getDebt(db, user.id, reminder.debt_id);
	const message =
		input.message === undefined ? reminder.message : parseMessage(input.message, debt);
	const stopAfter =
		input.stopAfter === undefined ? reminder.stop_after : parseStop(input.stopAfter);
	let { first_on, time_local, repeat_unit, repeat_every, occurrence, next_at } = reminder;
	if (input.on !== undefined || input.time !== undefined || input.repeat !== undefined) {
		const current = next_at ? localDateTime(new Date(next_at), timeZone).date : today(timeZone);
		first_on = input.on === undefined ? current : isoDate(input.on, "reminder date");
		time_local = input.time === undefined ? time_local : parseTime(input.time);
		if (input.repeat !== undefined)
			({ unit: repeat_unit, every: repeat_every } = parseRepeat(input.repeat));
		occurrence = 0;
		next_at = await firstInstant(db, debt.id, first_on, time_local, timeZone, now);
	}
	await db
		.prepare(
			`UPDATE reminders SET message = ?, first_on = ?, time_local = ?, repeat_unit = ?, repeat_every = ?,
			   stop_after = ?, occurrence = ?, next_at = ?, updated_at = ? WHERE id = ?`,
		)
		.bind(
			message,
			first_on,
			time_local,
			repeat_unit,
			repeat_every,
			stopAfter,
			occurrence,
			next_at,
			iso(now),
			reminder.id,
		)
		.run();
	return getReminder(db, user.id, reminder.id);
}

// ---------------------------------------------------------------------------
// Firing (the cron job)
// ---------------------------------------------------------------------------

export interface Due {
	userId: string;
	message: PushMessage;
}

type DueRow = ReminderRow & {
	timezone: string | null;
	counterparty_name: string;
	direction: DebtWithBalance["direction"];
	debt_status: DebtWithBalance["status"];
	abuse_reported_at: string | null;
	amount_minor: number;
	paid_minor: number;
	currency: string;
};

/**
 * Handles every reminder due by `now`: fires it (a nudge and a notification),
 * postpones it (cap, pause) or ends it (debt closed, used up). Returns the
 * notifications to send.
 */
export async function runDueReminders(db: D1Database, now = NOW()): Promise<Due[]> {
	const { results } = await db
		.prepare(
			`SELECT r.*, u.timezone, d.counterparty_name, d.direction, d.status AS debt_status,
			   d.abuse_reported_at, d.amount_minor, d.currency,
			   COALESCE((SELECT SUM(p.converted_minor) FROM payments p
			     WHERE p.debt_id = d.id AND p.status = 'confirmed'), 0) AS paid_minor
			 FROM reminders r JOIN debts d ON d.id = r.debt_id JOIN users u ON u.id = r.user_id
			 WHERE r.status = 'active' AND r.next_at <= ? ORDER BY r.next_at LIMIT 200`,
		)
		.bind(iso(now))
		.all<DueRow>();
	const notifications: Due[] = [];
	for (const r of results) {
		const timeZone = r.timezone ?? "UTC";
		const at = (date: string) => zonedInstant(date, r.time_local, timeZone);
		const tomorrow = () => at(addInterval(localDateTime(now, timeZone).date, "day", 1));

		if (!OPEN_STATUSES.includes(r.debt_status)) {
			await setNext(db, r.id, null, r.occurrence, "ended", now);
			continue;
		}
		// Paused: look again tomorrow, so it goes off soon after the pause ends.
		if (r.debt_status === "disputed" || r.abuse_reported_at) {
			await setNext(db, r.id, tomorrow(), r.occurrence, "active", now);
			continue;
		}
		const allowed = await capAllows(db, r.debt_id);
		if (allowed && allowed > now) {
			let next = at(localDateTime(allowed, timeZone).date);
			if (Date.parse(next) < allowed.getTime()) {
				next = at(addInterval(localDateTime(allowed, timeZone).date, "day", 1));
			}
			await setNext(db, r.id, next, r.occurrence, "active", now);
			continue;
		}

		// Fire.
		const nudgeId = randomId();
		const fired = await db
			.prepare("SELECT COUNT(*) AS n FROM nudges WHERE reminder_id = ?")
			.bind(r.id)
			.first<{ n: number }>();
		const count = (fired?.n ?? 0) + 1;
		// The next occurrence after now (skipping any missed while the cron was down).
		let k = r.occurrence + 1;
		let nextDate = occurrenceDate(r, k);
		while (nextDate && Date.parse(at(nextDate)) <= now.getTime()) nextDate = occurrenceDate(r, ++k);
		const done = !nextDate || (r.stop_after !== null && count >= r.stop_after);
		await db.batch([
			// An older nudge nobody marked sent is replaced by this one.
			db
				.prepare("UPDATE nudges SET status = 'missed' WHERE debt_id = ? AND status = 'due'")
				.bind(r.debt_id),
			db
				.prepare("INSERT INTO nudges (id, reminder_id, debt_id, due_at) VALUES (?, ?, ?, ?)")
				.bind(nudgeId, r.id, r.debt_id, iso(now)),
			db
				.prepare(
					"UPDATE reminders SET occurrence = ?, next_at = ?, status = ?, updated_at = ? WHERE id = ?",
				)
				.bind(k, done ? null : at(nextDate!), done ? "ended" : "active", iso(now), r.id),
		]);
		const balance = formatMoney(r.amount_minor - r.paid_minor, r.currency);
		notifications.push({
			userId: r.user_id,
			message:
				r.direction === "owed_to_me"
					? {
							title: `Time to nudge ${r.counterparty_name}`,
							body: `About ${balance}. Tap to send your message.`,
							url: `/n/${nudgeId}`,
							tag: `debt-${r.debt_id}`,
						}
					: {
							title: `Reminder: you owe ${r.counterparty_name} ${balance}`,
							body: "Tap to see your note.",
							url: `/n/${nudgeId}`,
							tag: `debt-${r.debt_id}`,
						},
		});
	}
	return notifications;
}

function setNext(
	db: D1Database,
	id: string,
	nextAt: string | null,
	occurrence: number,
	status: ReminderRow["status"],
	now: Date,
) {
	return db
		.prepare(
			"UPDATE reminders SET next_at = ?, occurrence = ?, status = ?, updated_at = ? WHERE id = ?",
		)
		.bind(nextAt, occurrence, status, iso(now), id)
		.run();
}

// ---------------------------------------------------------------------------
// Nudges: the message to send, and marking it sent
// ---------------------------------------------------------------------------

export interface NudgeDetail {
	nudge: NudgeRow;
	debt: DebtWithBalance;
	/** The message with {link} filled in. */
	text: string;
	/** True when the message needs a link that can't be recovered (regenerate_access). */
	linkMissing: boolean;
}

export async function getNudge(
	db: D1Database,
	links: Links,
	userId: string,
	nudgeId: string,
): Promise<NudgeDetail> {
	const row = await db
		.prepare(
			`SELECT n.*, r.message FROM nudges n JOIN reminders r ON r.id = n.reminder_id
			 WHERE n.id = ? AND r.user_id = ?`,
		)
		.bind(nudgeId, userId)
		.first<NudgeRow & { message: string }>();
	if (!row) throw notFound("reminder");
	const debt = await getDebt(db, userId, row.debt_id);
	const { message, ...nudge } = row;
	return { nudge, debt, ...(await renderMessage(db, links, debt, message)) };
}

export async function renderMessage(
	db: D1Database,
	links: Links,
	debt: DebtWithBalance,
	message: string,
): Promise<{ text: string; linkMissing: boolean }> {
	if (!message.includes("{link}")) return { text: message, linkMissing: false };
	const link = await readLink(db, links, debt.id);
	return link
		? { text: message.replaceAll("{link}", link), linkMissing: false }
		: { text: message, linkMissing: true };
}

/** The user sent the message themselves. Marks the given nudge, or the debt's latest one. */
export async function markNudgeSent(
	db: D1Database,
	userId: string,
	ref: { nudgeId?: string; debtId?: string },
	now = NOW(),
): Promise<NudgeRow> {
	const nudge = ref.nudgeId
		? await db
				.prepare(
					`SELECT n.* FROM nudges n JOIN debts d ON d.id = n.debt_id WHERE n.id = ? AND d.user_id = ?`,
				)
				.bind(ref.nudgeId, userId)
				.first<NudgeRow>()
		: await db
				.prepare(
					`SELECT n.* FROM nudges n JOIN debts d ON d.id = n.debt_id
					 WHERE n.debt_id = ? AND d.user_id = ? AND n.status = 'due' ORDER BY n.due_at DESC LIMIT 1`,
				)
				.bind(ref.debtId ?? "", userId)
				.first<NudgeRow>();
	if (!nudge) {
		throw new DomainError(
			ref.nudgeId
				? "That reminder doesn't exist, or isn't yours."
				: "There's no reminder waiting to be sent on this debt.",
		);
	}
	if (nudge.status === "sent") return nudge;
	await db
		.prepare("UPDATE nudges SET status = 'sent', sent_at = ? WHERE id = ?")
		.bind(iso(now), nudge.id)
		.run();
	return { ...nudge, status: "sent", sent_at: iso(now) };
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

export function reminderView(r: ReminderRow, debt: DebtWithBalance, timeZone: string | null) {
	const paused = debt.status === "disputed" || Boolean(debt.abuse_reported_at);
	return {
		reminderId: r.id,
		debtId: r.debt_id,
		counterpartyName: debt.counterparty_name,
		message: r.message,
		time: r.time_local,
		repeat:
			r.repeat_unit === "month"
				? r.repeat_every === 1
					? "every month"
					: `every ${r.repeat_every} months`
				: r.repeat_unit === "day"
					? r.repeat_every === 7
						? "every week"
						: `every ${r.repeat_every} days`
					: "once",
		stopAfter: r.stop_after ? `${r.stop_after} reminders` : "until paid",
		status: r.status === "active" && paused ? "paused" : r.status,
		pausedBecause: paused
			? debt.abuse_reported_at
				? "the other person reported abuse"
				: "the debt is disputed"
			: undefined,
		next:
			r.next_at && timeZone ? { ...localDateTime(new Date(r.next_at), timeZone), timeZone } : null,
	};
}

/** Nudges waiting to be sent, for the briefing and list_reminders. */
export async function dueNudges(db: D1Database, links: Links, userId: string) {
	const { results } = await db
		.prepare(
			`SELECT n.id FROM nudges n JOIN debts d ON d.id = n.debt_id
			 WHERE d.user_id = ? AND n.status = 'due' AND d.status IN ('open', 'disputed')
			 ORDER BY n.due_at LIMIT 50`,
		)
		.bind(userId)
		.all<{ id: string }>();
	return Promise.all(
		results.map(async ({ id }) => {
			const { nudge, debt, text, linkMissing } = await getNudge(db, links, userId, id);
			return {
				nudgeId: nudge.id,
				debtId: debt.id,
				direction: debt.direction,
				counterpartyName: debt.counterparty_name,
				balance: formatMoney(balanceMinor(debt), debt.currency),
				dueAt: nudge.due_at,
				text,
				linkMissing,
			};
		}),
	);
}
