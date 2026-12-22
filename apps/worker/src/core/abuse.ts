/**
 * Abuse reports and their review by the operator, on /admin. A report pauses
 * reminders at once (thread.ts, reminders.ts); here a person decides whether
 * they may go on. Reports about several debts also stop the account from
 * making new debt pages until they're reviewed.
 */
import type { User } from "../db/users.ts";
import { DomainError } from "./errors.ts";

/** Debts with a report waiting for review that stop an account from making new debt pages. */
export const REPORTS_TO_BLOCK = 3;

const WAITING = "abuse_reported_at IS NOT NULL AND abuse_reviewed_at IS NULL";

/**
 * Refuses a new debt page for a blocked account. Debts are counted rather than
 * reports, so one person reporting the same debt three times isn't enough.
 */
export async function requireNotBlocked(db: D1Database, user: User): Promise<void> {
	const row = await db
		.prepare(
			`SELECT blocked_at, (SELECT COUNT(*) FROM debts WHERE user_id = users.id AND ${WAITING}) AS waiting
			 FROM users WHERE id = ?`,
		)
		.bind(user.id)
		.first<{ blocked_at: string | null; waiting: number }>();
	if (row?.blocked_at) {
		throw new DomainError(
			"This account can't record new debts owed to the user, because of reports about notes on their debt pages. Existing debts still work.",
		);
	}
	if (row && row.waiting >= REPORTS_TO_BLOCK) {
		throw new DomainError(
			"This account can't record new debts owed to the user for now: people reported the notes on several debt pages, and Indebtio is reviewing the reports. Existing debts still work.",
		);
	}
}

/** What the operator reads to judge a report: the creditor's words and the debtor's reasons. */
export interface ReportedDebt {
	debtId: string;
	reportedAt: string;
	reviewedAt: string | null;
	note: string | null;
	reports: { reason: string; at: string }[];
	/** Everything the creditor wrote that the other person may have seen. */
	written: { kind: string; text: string; at: string }[];
}

export interface ReportedAccount {
	userId: string;
	name: string;
	since: string;
	blockedAt: string | null;
	waiting: number;
	debts: ReportedDebt[];
}

/** Accounts with reports waiting (oldest first), then blocked accounts and upheld reports. */
export async function listReportedAccounts(db: D1Database): Promise<ReportedAccount[]> {
	const { results: users } = await db
		.prepare(
			`SELECT u.id, u.display_name, u.created_at, u.blocked_at,
			   (SELECT COUNT(*) FROM debts WHERE user_id = u.id AND ${WAITING}) AS waiting,
			   (SELECT MIN(abuse_reported_at) FROM debts WHERE user_id = u.id AND ${WAITING}) AS oldest
			 FROM users u
			 WHERE u.blocked_at IS NOT NULL
			   OR u.id IN (SELECT user_id FROM debts WHERE abuse_reported_at IS NOT NULL)
			 ORDER BY oldest IS NULL, oldest LIMIT 50`,
		)
		.all<{
			id: string;
			display_name: string;
			created_at: string;
			blocked_at: string | null;
			waiting: number;
		}>();
	if (!users.length) return [];
	// Two batches, however many reports there are: a request can make only 50 queries.
	const debtsOf = await db.batch<{
		id: string;
		note: string | null;
		abuse_reported_at: string;
		abuse_reviewed_at: string | null;
	}>(
		users.map((u) =>
			db
				.prepare(
					`SELECT id, note, abuse_reported_at, abuse_reviewed_at FROM debts
					 WHERE user_id = ? AND abuse_reported_at IS NOT NULL
					 ORDER BY abuse_reviewed_at IS NOT NULL, abuse_reported_at LIMIT 20`,
				)
				.bind(u.id),
		),
	);
	const evidence = await readEvidence(
		db,
		debtsOf.flatMap(({ results }) => results.map((d) => d.id)),
	);
	return users.map((u, i) => ({
		userId: u.id,
		name: u.display_name,
		since: u.created_at,
		blockedAt: u.blocked_at,
		waiting: u.waiting,
		debts: debtsOf[i]!.results.map((d) => ({
			debtId: d.id,
			reportedAt: d.abuse_reported_at,
			reviewedAt: d.abuse_reviewed_at,
			note: d.note,
			...evidence.get(d.id)!,
		})),
	}));
}

type Evidence = Pick<ReportedDebt, "reports" | "written">;

/** The reports about each debt, and what its creditor wrote. */
async function readEvidence(db: D1Database, debtIds: string[]): Promise<Map<string, Evidence>> {
	if (!debtIds.length) return new Map();
	const rows = await db.batch(
		debtIds.flatMap((id) => [
			db
				.prepare(
					`SELECT json_extract(payload, '$.reason') AS reason, created_at AS at FROM debt_events
					 WHERE debt_id = ? AND type = 'abuse_report' ORDER BY id DESC LIMIT 20`,
				)
				.bind(id),
			db
				.prepare(
					`SELECT * FROM (
					   SELECT 'Message' AS kind, body AS text, created_at AS at FROM messages
					     WHERE debt_id = ?1 AND author = 'creditor'
					   UNION ALL
					   SELECT 'Reminder', message, created_at FROM reminders WHERE debt_id = ?1
					   UNION ALL
					   SELECT 'Reason', json_extract(payload, '$.reason'), created_at FROM debt_events
					     WHERE debt_id = ?1 AND actor = 'creditor' AND json_extract(payload, '$.reason') IS NOT NULL
					   UNION ALL
					   SELECT 'Note', json_extract(payload, '$.note'), created_at FROM debt_events
					     WHERE debt_id = ?1 AND type = 'details_updated' AND json_extract(payload, '$.note') IS NOT NULL
					 ) ORDER BY at DESC LIMIT 50`,
				)
				.bind(id),
		]),
	);
	return new Map(
		debtIds.map((id, i) => [
			id,
			{
				reports: rows[i * 2]!.results as Evidence["reports"],
				written: rows[i * 2 + 1]!.results as Evidence["written"],
			},
		]),
	);
}

/**
 * The operator's decision on one debt: "dismiss" lets reminders go on,
 * "uphold" keeps them paused. `reportedAt` is the report the operator read; if
 * another came in since, nothing changes and they look again.
 */
export async function reviewReport(
	db: D1Database,
	debtId: string,
	reportedAt: string,
	decision: "dismiss" | "uphold",
): Promise<void> {
	const same = `id = ? AND abuse_reported_at = ? AND abuse_reviewed_at IS NULL`;
	const [, updated] = await db.batch([
		// The event first: once the debt is updated, the condition no longer holds.
		db
			.prepare(
				`INSERT INTO debt_events (debt_id, type, actor, payload)
				 SELECT id, 'abuse_reviewed', 'system', ? FROM debts WHERE ${same}`,
			)
			.bind(
				JSON.stringify({ reminders: decision === "dismiss" ? "resumed" : "paused" }),
				debtId,
				reportedAt,
			),
		db
			.prepare(
				decision === "dismiss"
					? `UPDATE debts SET abuse_reported_at = NULL WHERE ${same}`
					: `UPDATE debts SET abuse_reviewed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE ${same}`,
			)
			.bind(debtId, reportedAt),
	]);
	if (!updated!.meta.changes) {
		throw new DomainError(
			"This report was already reviewed, or a new one just came in. Nothing was changed.",
		);
	}
}

export async function setBlocked(db: D1Database, userId: string, blocked: boolean): Promise<void> {
	await db
		.prepare(
			blocked
				? "UPDATE users SET blocked_at = COALESCE(blocked_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) WHERE id = ?"
				: "UPDATE users SET blocked_at = NULL WHERE id = ?",
		)
		.bind(userId)
		.run();
}
