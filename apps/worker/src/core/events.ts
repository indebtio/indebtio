/** The append-only log of everything that happened to a debt. */
import { toDecimal } from "./money.ts";

export type Actor = "creditor" | "debtor" | "system";

export type EventType =
	| "created"
	| "amount_added"
	| "amount_corrected"
	| "details_updated"
	| "access_regenerated"
	| "payment_recorded"
	| "payment_reported"
	| "payment_confirmed"
	| "payment_rejected"
	| "payment_undone"
	| "acknowledged"
	| "plan_proposed"
	| "plan_accepted"
	| "plan_declined"
	| "disputed"
	| "dispute_resolved"
	| "message"
	| "abuse_report"
	| "abuse_reviewed"
	| "closed"
	| "reopened";

export interface EventRow {
	id: number;
	debt_id: string;
	type: EventType;
	actor: Actor;
	payload: string;
	created_at: string;
}

/** An insert to run in the same batch as the change it records. */
export function event(
	db: D1Database,
	debtId: string,
	type: EventType,
	actor: Actor,
	payload: Record<string, unknown>,
	/** The assistant's requestId, when the event itself is what a retry must not repeat. */
	requestId?: string,
): D1PreparedStatement {
	return db
		.prepare(
			"INSERT INTO debt_events (debt_id, type, actor, payload, request_id) VALUES (?, ?, ?, ?, ?)",
		)
		.bind(debtId, type, actor, JSON.stringify(payload), requestId ?? null);
}

/** An event as tools return it: amounts stored as minor units (`amountMinor`) become decimals (`amount`). */
export function eventView(row: EventRow, currency: string) {
	const details: Record<string, unknown> = {};
	// What someone wrote in an abuse report is only for the operator (abuse.ts). Tools
	// answer the person who was reported, and seeing it could put the reporter at risk.
	if (row.type === "abuse_report") {
		return { type: row.type, by: row.actor, at: row.created_at, details };
	}
	for (const [key, value] of Object.entries(JSON.parse(row.payload) as Record<string, unknown>)) {
		if (key.endsWith("Minor") && typeof value === "number") {
			details[key.slice(0, -5)] = toDecimal(value, currency);
		} else {
			details[key] = value;
		}
	}
	return { type: row.type, by: row.actor, at: row.created_at, details };
}
