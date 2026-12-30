/** Everything Indebtio stores about a user's debts, as JSON or CSV. */
import type { User } from "../db/users.ts";
import { debtView, WITH_BALANCE, type DebtWithBalance } from "./debts.ts";
import { eventView, type EventRow } from "./events.ts";
import { toDecimal } from "./money.ts";
import { payDetails } from "./pay.ts";
import { paymentView, type PaymentRow } from "./payments.ts";
import type { ReminderRow } from "./reminders.ts";
import { messageView, planView, type MessageRow, type PlanRow } from "./thread.ts";

function group<T extends { debt_id: string }>(rows: T[]): (debtId: string) => T[] {
	const map = new Map<string, T[]>();
	for (const row of rows) {
		const list = map.get(row.debt_id);
		if (list) list.push(row);
		else map.set(row.debt_id, [row]);
	}
	return (debtId) => map.get(debtId) ?? [];
}

/**
 * Reads it all in one batch, which counts as one query on Cloudflare's free
 * tier. What others wrote in abuse reports is left out (see eventView).
 */
export async function exportJson(db: D1Database, user: User) {
	const of = (table: string, order: string) =>
		db
			.prepare(
				`SELECT t.* FROM ${table} t JOIN debts d ON d.id = t.debt_id WHERE d.user_id = ? ORDER BY ${order}`,
			)
			.bind(user.id);
	const [debts, payments, plans, messages, events, reminders] = await db.batch([
		db.prepare(`${WITH_BALANCE} WHERE d.user_id = ? ORDER BY d.created_at`).bind(user.id),
		of("payments", "t.paid_on, t.created_at"),
		of("payment_plans", "t.created_at"),
		of("messages", "t.created_at, t.rowid"),
		of("debt_events", "t.id"),
		of("reminders", "t.created_at"),
	]);
	const paymentsOf = group(payments!.results as PaymentRow[]);
	const plansOf = group(plans!.results as PlanRow[]);
	const messagesOf = group(messages!.results as MessageRow[]);
	const eventsOf = group(events!.results as EventRow[]);
	const remindersOf = group(reminders!.results as ReminderRow[]);
	return {
		exportedAt: new Date().toISOString(),
		account: {
			displayName: user.display_name,
			homeCurrency: user.home_currency,
			timezone: user.timezone,
			retentionMonths: user.retention_months,
			paymentDetails: payDetails(user),
			createdAt: user.created_at,
		},
		debts: (debts!.results as DebtWithBalance[]).map((debt) => ({
			...debtView(debt, user.timezone),
			payments: paymentsOf(debt.id).map((p) => paymentView(p, debt.currency)),
			plans: plansOf(debt.id).map((p) => planView(p, debt, paymentsOf(debt.id))),
			messages: messagesOf(debt.id).map(messageView),
			reminders: remindersOf(debt.id).map((r) => ({
				message: r.message,
				firstOn: r.first_on,
				time: r.time_local,
				status: r.status,
				createdAt: r.created_at,
			})),
			timeline: eventsOf(debt.id).map((e) => eventView(e, debt.currency)),
		})),
	};
}

/** A cell that spreadsheets show as text: names and notes can't start a formula. */
function cell(value: string | null): string {
	const text = value ?? "";
	const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
	return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

/** One line per debt and per payment, for a spreadsheet. */
export async function exportCsv(db: D1Database, user: User): Promise<string> {
	const [debts, payments] = await db.batch([
		db.prepare(`${WITH_BALANCE} WHERE d.user_id = ? ORDER BY d.created_at`).bind(user.id),
		db
			.prepare(
				`SELECT p.* FROM payments p JOIN debts d ON d.id = p.debt_id WHERE d.user_id = ?
				 ORDER BY p.paid_on, p.created_at`,
			)
			.bind(user.id),
	]);
	const paymentsOf = group(payments!.results as PaymentRow[]);
	const lines = [
		[
			"type",
			"date",
			"person",
			"direction",
			"amount",
			"currency",
			"balance",
			"status",
			"note",
			"id",
		],
	];
	for (const d of debts!.results as DebtWithBalance[]) {
		const shared = [d.counterparty_name, d.direction];
		lines.push([
			"debt",
			d.lent_on,
			...shared,
			toDecimal(d.amount_minor, d.currency),
			d.currency,
			toDecimal(d.amount_minor - d.paid_minor, d.currency),
			d.status,
			d.note ?? "",
			d.id,
		]);
		for (const p of paymentsOf(d.id)) {
			lines.push([
				"payment",
				p.paid_on,
				...shared,
				toDecimal(p.amount_minor, p.currency),
				p.currency,
				"",
				paymentView(p).status,
				p.note ?? "",
				p.id,
			]);
		}
	}
	return `${lines.map((line) => line.map(cell).join(",")).join("\r\n")}\r\n`;
}
