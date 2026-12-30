/**
 * The private calendar: due dates and reminders as an iCalendar feed that a
 * calendar app subscribes to. Whoever has the address can read it, so it's made
 * only on the account page, only its hash is stored, and making a new one ends
 * the old one.
 */
import { sha256Hex } from "../crypto.ts";
import type { User } from "../db/users.ts";
import { randomToken } from "./access.ts";
import { addInterval } from "./dates.ts";
import { balanceMinor, listDebts } from "./debts.ts";
import { formatMoney } from "./money.ts";

export async function makeCalendar(db: D1Database, userId: string, baseUrl: string) {
	const token = randomToken();
	await db
		.prepare("UPDATE users SET calendar_hash = ? WHERE id = ?")
		.bind(await sha256Hex(token), userId)
		.run();
	return new URL(`/c/${token}.ics`, baseUrl).toString();
}

export async function removeCalendar(db: D1Database, userId: string): Promise<void> {
	await db.prepare("UPDATE users SET calendar_hash = NULL WHERE id = ?").bind(userId).run();
}

export async function calendarUser(db: D1Database, token: string): Promise<User | null> {
	return db
		.prepare("SELECT * FROM users WHERE calendar_hash = ?")
		.bind(await sha256Hex(token))
		.first<User>();
}

const escape = (text: string) => text.replace(/[\\;,]/g, "\\$&").replace(/\s+/g, " ");

/** Lines are at most 75 bytes; longer ones continue after a line break and a space. */
function fold(line: string): string {
	const parts: string[] = [];
	let part = "";
	let bytes = 0;
	for (const char of line) {
		const size = new TextEncoder().encode(char).length;
		if (bytes + size > 73) {
			parts.push(part);
			part = "";
			bytes = 0;
		}
		part += char;
		bytes += size;
	}
	return [...parts, part].join("\r\n ");
}

const compact = (value: string) => value.replace(/[-:]|\.\d+/g, "");

export async function calendarFeed(db: D1Database, user: User): Promise<string> {
	const [debts, { results: reminders }] = await Promise.all([
		listDebts(db, user.id),
		db
			.prepare(
				`SELECT r.id, r.debt_id, r.next_at FROM reminders r JOIN debts d ON d.id = r.debt_id
				 WHERE r.user_id = ? AND r.status = 'active' AND r.next_at IS NOT NULL
				   AND d.status = 'open' AND d.abuse_reported_at IS NULL`,
			)
			.bind(user.id)
			.all<{ id: string; debt_id: string; next_at: string }>(),
	]);
	const stamp = compact(new Date().toISOString());
	const entry = (id: string, when: string[], title: string) => [
		"BEGIN:VEVENT",
		`UID:${id}@indebt.io`,
		`DTSTAMP:${stamp}`,
		...when,
		`SUMMARY:${escape(title)}`,
		"TRANSP:TRANSPARENT",
		"END:VEVENT",
	];
	const byId = new Map(debts.map((debt) => [debt.id, debt]));
	const lines = [
		"BEGIN:VCALENDAR",
		"VERSION:2.0",
		"PRODID:-//Indebtio//Indebtio//EN",
		"CALSCALE:GREGORIAN",
		"X-WR-CALNAME:Indebtio",
		"REFRESH-INTERVAL;VALUE=DURATION:PT6H",
		"X-PUBLISHED-TTL:PT6H",
		...debts.flatMap((debt) => {
			if (!debt.due_on) return [];
			const left = formatMoney(balanceMinor(debt), debt.currency);
			const name = debt.counterparty_name;
			return entry(
				`due-${debt.id}`,
				[
					`DTSTART;VALUE=DATE:${compact(debt.due_on)}`,
					`DTEND;VALUE=DATE:${compact(addInterval(debt.due_on, "day", 1))}`,
				],
				debt.direction === "owed_to_me" ? `${name}: ${left} is due` : `Pay ${name} ${left}`,
			);
		}),
		...reminders.flatMap((reminder) => {
			const debt = byId.get(reminder.debt_id);
			if (!debt) return [];
			return entry(
				`reminder-${reminder.id}`,
				[`DTSTART:${compact(reminder.next_at)}`, "DURATION:PT15M"],
				debt.direction === "owed_to_me"
					? `Send ${debt.counterparty_name} a reminder`
					: `Reminder: you owe ${debt.counterparty_name}`,
			);
		}),
		"END:VCALENDAR",
	];
	return `${lines.map(fold).join("\r\n")}\r\n`;
}
