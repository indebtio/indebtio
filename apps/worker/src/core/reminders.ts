/**
 * Reminders. Indebtio never contacts the other person: when a reminder comes
 * due it tells the user (push notification, briefing), and the user sends the
 * drafted message from their own chat app, then marks it sent.
 *
 * A reminder can follow an accepted payment plan instead of having its own
 * dates. It then goes off for each installment that isn't paid yet.
 *
 * Server-enforced limits, whatever the assistant asks for:
 * - at most one nudge per debt every 7 days, and one active reminder per debt;
 * - only between 08:00 and 21:00 in the user's timezone;
 * - paused while the debt is disputed or reported for abuse, ended when it closes.
 */
import { randomId } from "../crypto.ts";
import type { User } from "../db/users.ts";
import { decryptLink, readLink, type Links } from "./access.ts";
import { addInterval, clockTime, isoDate, localDateTime, today, zonedInstant } from "./dates.ts";
import {
	balanceMinor,
	getDebt,
	OPEN_STATUSES,
	WITH_BALANCE,
	type DebtWithBalance,
} from "./debts.ts";
import { DomainError, notFound } from "./errors.ts";
import { formatMoney } from "./money.ts";
import { listPayments } from "./payments.ts";
import type { PushMessage } from "./push.ts";
import { installments, listPlans, type CountedPayment, type PlanRow } from "./thread.ts";

export const CAP_DAYS = 7;
/**
 * Taken off the cap, so a weekly reminder keeps its day: the cron job doesn't
 * start on the same second every time, and a week with a clock change is an hour short.
 */
const CAP_SLACK_MS = 2 * 3_600_000;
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
	/** 1: goes off for each unpaid installment of the accepted plan, days_before it. */
	follows_plan: number;
	days_before: number;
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
	/** What was left of the installment, when the reminder follows a plan. */
	amount_minor: number | null;
}

/** How often, as the assistant says it. */
export type Repeat =
	| { every: "week" }
	| { every: "month"; count?: number }
	| { every: "days"; count: number }
	/** With each installment of the accepted payment plan. */
	| { every: "installment"; daysBefore?: number };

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

function parseRepeat(repeat: Exclude<Repeat, { every: "installment" }> | null | undefined) {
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

function parseMessage(message: string, debt: DebtWithBalance, followsPlan: boolean): string {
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
	if (!followsPlan && clean.includes("{amount}")) {
		throw new DomainError(
			"{amount} only works in a reminder that follows a payment plan (repeat every: installment). Write the amount in the message, or leave it out: the debt page shows it.",
		);
	}
	return clean;
}

// ---------------------------------------------------------------------------
// Following a payment plan
// ---------------------------------------------------------------------------

/** What it takes to work out a plan's installments. */
interface PlanFacts {
	plan: PlanRow;
	debt: Pick<DebtWithBalance, "amount_minor" | "paid_minor">;
	payments: CountedPayment[];
}

/** Each installment with the local date its reminder goes off, oldest first. */
function planSteps({ plan, debt, payments }: PlanFacts, daysBefore: number) {
	return installments(plan, debt, payments).map((i) => ({
		dueOn: i.dueOn,
		date: addInterval(i.dueOn, "day", -daysBefore),
		unpaidMinor: i.amountMinor - i.paidMinor,
	}));
}

/** Whether a local date and time has come, given the local time now. */
const hasCome = (date: string, time: string, local: { date: string; time: string }) =>
	date < local.date || (date === local.date && time <= local.time);

async function acceptedPlan(db: D1Database, debt: DebtWithBalance): Promise<PlanFacts> {
	const plan = (await listPlans(db, debt.id)).find((p) => p.status === "accepted");
	if (!plan) {
		throw new DomainError(
			"This debt has no accepted payment plan to follow. Give the reminder a date instead, with another repeat if the user wants one.",
		);
	}
	return { plan, debt, payments: await listPayments(db, debt.id) };
}

/** When a reminder that follows the plan goes off next, or null if nothing is left to remind about. */
async function nextPlanReminder(
	db: D1Database,
	debt: DebtWithBalance,
	input: { daysBefore: number; time: string; timeZone: string; now: Date },
): Promise<{ date: string; at: string } | null> {
	const local = localDateTime(input.now, input.timeZone);
	const step = planSteps(await acceptedPlan(db, debt), input.daysBefore).find(
		(s) => s.unpaidMinor > 0 && !hasCome(s.date, input.time, local),
	);
	return step ? { date: step.date, at: zonedInstant(step.date, input.time, input.timeZone) } : null;
}

/** After a new plan is accepted: a reminder that followed the old one follows this one. */
export async function followNewPlan(
	db: D1Database,
	user: User,
	debt: DebtWithBalance,
	now = NOW(),
): Promise<ReminderRow | null> {
	const reminder = await activeReminder(db, debt.id);
	if (!reminder?.follows_plan) return reminder;
	const next = await nextPlanReminder(db, debt, {
		daysBefore: reminder.days_before,
		time: reminder.time_local,
		timeZone: requireTimeZone(user),
		now,
	});
	await db
		.prepare(
			"UPDATE reminders SET first_on = ?, next_at = ?, status = ?, updated_at = ? WHERE id = ?",
		)
		.bind(
			next?.date ?? reminder.first_on,
			next?.at ?? null,
			next ? "active" : "ended",
			iso(now),
			reminder.id,
		)
		.run();
	return next ? getReminder(db, user.id, reminder.id) : null;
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

/** The earliest instant the 7-day cap allows the next nudge, or null if any time. */
const capAllows = (last: string | null): Date | null =>
	last ? new Date(Date.parse(last) + CAP_DAYS * 86_400_000 - CAP_SLACK_MS) : null;

function describeWhen(instant: string, timeZone: string): string {
	const { date, time } = localDateTime(new Date(instant), timeZone);
	return `${date} at ${time}`;
}

export async function scheduleReminder(
	db: D1Database,
	user: User,
	debt: DebtWithBalance,
	input: ReminderInput & { message: string },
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
	const follows = input.repeat?.every === "installment";
	const message = parseMessage(input.message, debt, follows);
	const time = parseTime(input.time);
	const stopAfter = parseStop(input.stopAfter);
	const schedule = await parseSchedule(db, debt, { ...input, time }, timeZone, now);
	const id = randomId();
	await db
		.prepare(
			`INSERT INTO reminders (id, debt_id, user_id, message, first_on, time_local, repeat_unit,
			   repeat_every, stop_after, next_at, follows_plan, days_before)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		)
		.bind(
			id,
			debt.id,
			user.id,
			message,
			schedule.firstOn,
			time,
			schedule.unit,
			schedule.every,
			stopAfter,
			schedule.nextAt,
			follows ? 1 : 0,
			schedule.daysBefore,
		)
		.run();
	return getReminder(db, user.id, id);
}

/** Works out when a reminder goes off: on its own dates, or with the payment plan. */
async function parseSchedule(
	db: D1Database,
	debt: DebtWithBalance,
	input: { on?: string; time: string; repeat?: Repeat | null },
	timeZone: string,
	now: Date,
) {
	const { on, time, repeat } = input;
	if (repeat?.every === "installment") {
		if (on !== undefined) {
			throw new DomainError(
				"A reminder that follows the payment plan gets its dates from the plan, so leave out the date. Use daysBefore to be earlier than the due date.",
			);
		}
		const daysBefore = repeat.daysBefore ?? 0;
		const first = await nextPlanReminder(db, debt, { daysBefore, time, timeZone, now });
		if (!first) {
			throw new DomainError(
				"The plan has no unpaid installment left to remind about in time. Give the reminder a date instead.",
			);
		}
		return { firstOn: first.date, nextAt: first.at, unit: null, every: null, daysBefore };
	}
	if (on === undefined) throw new DomainError("Which date? The reminder needs its first date.");
	const { unit, every } = parseRepeat(repeat);
	const firstOn = isoDate(on, "reminder date");
	const nextAt = await firstInstant(db, debt.id, firstOn, time, timeZone, now);
	return { firstOn, nextAt, unit, every, daysBefore: 0 };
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
	const allowed = capAllows(await lastNudge(db, debtId));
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
	const follows =
		input.repeat === undefined
			? reminder.follows_plan === 1
			: input.repeat?.every === "installment";
	if (follows && input.repeat === undefined && input.on !== undefined) {
		throw new DomainError(
			"This reminder follows the payment plan, so its dates come from the plan. To give it its own date, set repeat too (null for once).",
		);
	}
	// Checked even when only the schedule changes: {amount} needs a plan to follow.
	const message = parseMessage(input.message ?? reminder.message, debt, follows);
	const stopAfter =
		input.stopAfter === undefined ? reminder.stop_after : parseStop(input.stopAfter);
	let { first_on, time_local, repeat_unit, repeat_every, occurrence, next_at, days_before } =
		reminder;
	if (input.on !== undefined || input.time !== undefined || input.repeat !== undefined) {
		time_local = input.time === undefined ? time_local : parseTime(input.time);
		const current = next_at ? localDateTime(new Date(next_at), timeZone).date : today(timeZone);
		const schedule = await parseSchedule(
			db,
			debt,
			{
				on: follows ? input.on : (input.on ?? current),
				time: time_local,
				repeat: input.repeat === undefined ? currentRepeat(reminder) : input.repeat,
			},
			timeZone,
			now,
		);
		first_on = schedule.firstOn;
		next_at = schedule.nextAt;
		repeat_unit = schedule.unit;
		repeat_every = schedule.every;
		days_before = schedule.daysBefore;
		occurrence = 0;
	}
	await db
		.prepare(
			`UPDATE reminders SET message = ?, first_on = ?, time_local = ?, repeat_unit = ?, repeat_every = ?,
			   stop_after = ?, occurrence = ?, next_at = ?, follows_plan = ?, days_before = ?, updated_at = ?
			 WHERE id = ?`,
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
			follows ? 1 : 0,
			days_before,
			iso(now),
			reminder.id,
		)
		.run();
	return getReminder(db, user.id, reminder.id);
}

/** A stored reminder's repeat, as it was given. */
function currentRepeat(r: ReminderRow): Repeat | null {
	if (r.follows_plan) return { every: "installment", daysBefore: r.days_before };
	if (!r.repeat_unit || !r.repeat_every) return null;
	return r.repeat_unit === "month"
		? { every: "month", count: r.repeat_every }
		: { every: "days", count: r.repeat_every };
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
	last_nudge_at: string | null;
	nudge_count: number;
	/** The accepted plan and the debt's payments as JSON, only when it follows a plan. */
	plan: string | null;
	payments: string | null;
};

const monthDay = new Intl.DateTimeFormat("en-GB", {
	day: "numeric",
	month: "long",
	timeZone: "UTC",
});

/**
 * Handles every reminder due by `now`: fires it (a nudge and a notification),
 * postpones it (cap, pause) or ends it (debt closed, used up). Returns the
 * notifications to send. One query reads everything and one batch writes it,
 * because a cron run can make only 50 queries on the free tier. The same goes
 * for notifications, so it takes no more reminders than it can send; the rest
 * are still due in the next run.
 */
export async function runDueReminders(db: D1Database, now = NOW()): Promise<Due[]> {
	const { results } = await db
		.prepare(
			`SELECT r.*, u.timezone, d.counterparty_name, d.direction, d.status AS debt_status,
			   d.abuse_reported_at, d.amount_minor, d.currency,
			   COALESCE((SELECT SUM(p.converted_minor) FROM payments p
			     WHERE p.debt_id = d.id AND p.status = 'confirmed'), 0) AS paid_minor,
			   (SELECT MAX(due_at) FROM nudges WHERE debt_id = d.id) AS last_nudge_at,
			   (SELECT COUNT(*) FROM nudges WHERE reminder_id = r.id) AS nudge_count,
			   CASE WHEN r.follows_plan THEN (SELECT json_object('installment_minor', installment_minor,
			       'interval', interval, 'start_on', start_on, 'created_at', created_at, 'decided_at', decided_at)
			     FROM payment_plans WHERE debt_id = d.id AND status = 'accepted' LIMIT 1) END AS plan,
			   CASE WHEN r.follows_plan THEN (SELECT json_group_array(json_object('status', status,
			       'decided_at', decided_at, 'converted_minor', converted_minor))
			     FROM payments WHERE debt_id = d.id) END AS payments
			 FROM reminders r JOIN debts d ON d.id = r.debt_id JOIN users u ON u.id = r.user_id
			 WHERE r.id IN (
			   SELECT id FROM (SELECT id, SUM(devices) OVER (ORDER BY next_at, id) AS pushes FROM (
			     SELECT id, next_at, (SELECT COUNT(*) FROM push_subscriptions p
			       WHERE p.user_id = reminders.user_id) AS devices
			     FROM reminders WHERE status = 'active' AND next_at <= ? ORDER BY next_at, id LIMIT 200))
			   WHERE pushes <= ${MAX_PUSHES})
			 ORDER BY r.next_at`,
		)
		.bind(iso(now))
		.all<DueRow>();
	const notifications: Due[] = [];
	const writes: D1PreparedStatement[] = [];
	for (const r of results) {
		const timeZone = r.timezone ?? "UTC";
		const at = (date: string) => zonedInstant(date, r.time_local, timeZone);
		const local = localDateTime(now, timeZone);
		const tomorrow = () => at(addInterval(local.date, "day", 1));
		const set = (nextAt: string | null, occurrence = r.occurrence) =>
			writes.push(setNext(db, r.id, nextAt, occurrence, now));

		if (!OPEN_STATUSES.includes(r.debt_status)) {
			set(null);
			continue;
		}
		// Paused: look again tomorrow, so it goes off soon after the pause ends.
		if (r.debt_status === "disputed" || r.abuse_reported_at) {
			set(tomorrow());
			continue;
		}
		const allowed = capAllows(r.last_nudge_at);
		if (allowed && allowed > now) {
			let next = at(localDateTime(allowed, timeZone).date);
			if (Date.parse(next) < allowed.getTime()) {
				next = at(addInterval(localDateTime(allowed, timeZone).date, "day", 1));
			}
			set(next);
			continue;
		}

		let k = r.occurrence + 1;
		let nextDate: string | null;
		let installment: { dueOn: string; unpaidMinor: number } | undefined;
		if (r.follows_plan) {
			const steps = r.plan
				? planSteps(
						{
							plan: JSON.parse(r.plan) as PlanRow,
							debt: r,
							payments: JSON.parse(r.payments ?? "[]") as CountedPayment[],
						},
						r.days_before,
					)
				: [];
			installment = steps.findLast((s) => hasCome(s.date, r.time_local, local));
			nextDate = steps.find((s) => !hasCome(s.date, r.time_local, local))?.date ?? null;
			// Already paid, or the plan was replaced by one that starts later: nothing to send.
			if (!installment || installment.unpaidMinor <= 0) {
				set(nextDate ? at(nextDate) : null, k);
				continue;
			}
		} else {
			// The next occurrence after now (skipping any missed while the cron was down).
			nextDate = occurrenceDate(r, k);
			while (nextDate && Date.parse(at(nextDate)) <= now.getTime()) {
				nextDate = occurrenceDate(r, ++k);
			}
		}

		// Fire.
		const nudgeId = randomId();
		const done = !nextDate || (r.stop_after !== null && r.nudge_count + 1 >= r.stop_after);
		writes.push(
			// An older nudge nobody marked sent is replaced by this one.
			db
				.prepare("UPDATE nudges SET status = 'missed' WHERE debt_id = ? AND status = 'due'")
				.bind(r.debt_id),
			db
				.prepare(
					"INSERT INTO nudges (id, reminder_id, debt_id, due_at, amount_minor) VALUES (?, ?, ?, ?, ?)",
				)
				.bind(nudgeId, r.id, r.debt_id, iso(now), installment?.unpaidMinor ?? null),
			setNext(db, r.id, done ? null : at(nextDate!), k, now),
		);
		const balance = formatMoney(r.amount_minor - r.paid_minor, r.currency);
		notifications.push({
			userId: r.user_id,
			message:
				r.direction === "owed_to_me"
					? {
							title: `Time to nudge ${r.counterparty_name}`,
							body: installment
								? `${formatMoney(installment.unpaidMinor, r.currency)} due ${monthDay.format(new Date(installment.dueOn))}. Tap to send your message.`
								: `About ${balance}. Tap to send your message.`,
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
	if (writes.length) await db.batch(writes);
	return notifications;
}

/**
 * Notifications per run. A cron run can make 50 requests: 15 are for webhooks,
 * 10 for deletion notices (retention.ts) and a few for exchange rates.
 */
export const MAX_PUSHES = 20;

/** Notifications one user gets per run. With more due, a single one says how many. */
const MAX_SEPARATE = 3;

/** Keeps one user with many reminders from using up the requests a cron run can make. */
export function groupDue(due: Due[]): Due[] {
	const byUser = Map.groupBy(due, (d) => d.userId);
	return [...byUser].flatMap(([userId, list]) =>
		list.length <= MAX_SEPARATE
			? list
			: [
					{
						userId,
						message: {
							title: `${list.length} reminders are due`,
							body: "Ask your assistant what's new.",
							tag: "reminders",
						},
					},
				],
	);
}

/** Without a next time, the reminder has ended. */
function setNext(db: D1Database, id: string, nextAt: string | null, occurrence: number, now: Date) {
	return db
		.prepare(
			"UPDATE reminders SET next_at = ?, occurrence = ?, status = ?, updated_at = ? WHERE id = ?",
		)
		.bind(nextAt, occurrence, nextAt ? "active" : "ended", iso(now), id);
}

// ---------------------------------------------------------------------------
// Nudges: the message to send, and marking it sent
// ---------------------------------------------------------------------------

export interface NudgeDetail {
	nudge: NudgeRow;
	debt: DebtWithBalance;
	/** The message with {link} and {amount} filled in. */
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
	const link = message.includes("{link}") ? await readLink(db, links, debt.id) : null;
	return { nudge, debt, ...fillIn(message, nudge.amount_minor, debt.currency, link) };
}

/** The message with {amount} and {link} filled in. */
function fillIn(
	message: string,
	amountMinor: number | null,
	currency: string,
	link: string | null,
) {
	const text =
		amountMinor === null
			? message
			: message.replaceAll("{amount}", formatMoney(amountMinor, currency));
	if (!text.includes("{link}")) return { text, linkMissing: false };
	return link
		? { text: text.replaceAll("{link}", link), linkMissing: false }
		: { text, linkMissing: true };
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
		if (ref.nudgeId) throw notFound("reminder");
		throw new DomainError("There's no reminder waiting to be sent on this debt.");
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
		repeat: r.follows_plan
			? `with each unpaid installment of the payment plan${r.days_before ? `, ${r.days_before} ${r.days_before === 1 ? "day" : "days"} before it's due` : ""}`
			: r.repeat_unit === "month"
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

/**
 * Nudges waiting to be sent, for the briefing and list_reminders. One query for
 * all of them: a request can make only 50 on the free tier.
 */
export async function dueNudges(db: D1Database, links: Links, userId: string) {
	const { results } = await db
		.prepare(
			`SELECT d.*, n.id AS nudge_id, n.due_at, n.amount_minor AS nudge_amount_minor, r.message,
			   a.token_cipher
			 FROM (${WITH_BALANCE} WHERE d.user_id = ? AND d.status IN ('open', 'disputed')) d
			 JOIN nudges n ON n.debt_id = d.id AND n.status = 'due'
			 JOIN reminders r ON r.id = n.reminder_id
			 LEFT JOIN debt_access a ON a.debt_id = d.id
			 ORDER BY n.due_at LIMIT 50`,
		)
		.bind(userId)
		.all<
			DebtWithBalance & {
				nudge_id: string;
				due_at: string;
				nudge_amount_minor: number | null;
				message: string;
				token_cipher: string | null;
			}
		>();
	return Promise.all(
		results.map(async (row) => {
			const link = row.message.includes("{link}")
				? await decryptLink(links, row.id, row.token_cipher)
				: null;
			return {
				nudgeId: row.nudge_id,
				debtId: row.id,
				direction: row.direction,
				counterpartyName: row.counterparty_name,
				balance: formatMoney(balanceMinor(row), row.currency),
				dueAt: row.due_at,
				...fillIn(row.message, row.nudge_amount_minor, row.currency, link),
			};
		}),
	);
}
