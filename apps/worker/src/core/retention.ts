/**
 * Deleting data: one debt, the whole account, and closed debts whose retention
 * period is over. Everything about a debt hangs off its row and goes with it.
 */
import { DomainError } from "./errors.ts";
import { getDebt, type DebtWithBalance } from "./debts.ts";
import type { PushMessage } from "./push.ts";

/** How long before automatic deletion the user is told. */
export const NOTICE_DAYS = 30;

/** Notifications per run; see MAX_PUSHES in reminders.ts. The rest are told in the next one. */
const MAX_PUSHES = 10;

/**
 * Deletes a debt for good, with its payments, messages, reminders and page. Not
 * while an abuse report is waiting: that would remove what the operator has to read.
 */
export async function deleteDebt(
	db: D1Database,
	userId: string,
	debtId: string,
): Promise<DebtWithBalance> {
	const debt = await getDebt(db, userId, debtId);
	const deleted = await db
		.prepare(
			`DELETE FROM debts WHERE id = ? AND user_id = ?
			   AND (abuse_reported_at IS NULL OR abuse_reviewed_at IS NOT NULL) RETURNING id`,
		)
		.bind(debt.id, userId)
		.first();
	if (!deleted) {
		throw new DomainError(
			"The other person reported this debt's notes, and Indebtio hasn't reviewed the report yet. It can be deleted after the review.",
		);
	}
	return debt;
}

/** Deletes the account and everything in it. Assistants' access is revoked by the caller. */
export async function deleteAccount(db: D1Database, userId: string): Promise<void> {
	await db.prepare("DELETE FROM users WHERE id = ?").bind(userId).run();
}

/** When a closed debt `d` of user `u` is due to go, before any notice. */
const DUE = "datetime(d.closed_at, '+' || u.retention_months || ' months')";

/**
 * The retention job. First it gives notice on debts with less than 30 days
 * left, then deletes those whose time is up and whose notice is 30 days old.
 * Debts with an abuse report waiting stay until the operator has read it.
 */
export async function runRetention(
	db: D1Database,
	now = new Date(),
): Promise<{ deleted: number; notices: { userId: string; message: PushMessage }[] }> {
	const at = now.toISOString();
	const toWarn = `d.closed_at IS NOT NULL AND d.deletion_warned_at IS NULL
		AND datetime(${DUE}, '-${NOTICE_DAYS} days') <= datetime(?1)`;
	const [warned, deleted] = await db.batch<{ user_id: string }>([
		db
			.prepare(
				`UPDATE debts SET deletion_warned_at = ?1 WHERE id IN (
				   SELECT d.id FROM debts d JOIN users u ON u.id = d.user_id
				   WHERE ${toWarn} AND u.id IN (
				     SELECT id FROM (SELECT id, SUM(devices) OVER (ORDER BY id) AS pushes FROM (
				       SELECT DISTINCT u.id, (SELECT COUNT(*) FROM push_subscriptions p
				         WHERE p.user_id = u.id) AS devices
				       FROM debts d JOIN users u ON u.id = d.user_id WHERE ${toWarn}))
				     WHERE pushes <= ${MAX_PUSHES}) LIMIT 500)
				 RETURNING user_id`,
			)
			.bind(at),
		db
			.prepare(
				`DELETE FROM debts WHERE id IN (
				   SELECT d.id FROM debts d JOIN users u ON u.id = d.user_id
				   WHERE d.closed_at IS NOT NULL AND ${DUE} <= datetime(?1)
				     AND datetime(d.deletion_warned_at, '+${NOTICE_DAYS} days') <= datetime(?1)
				     AND (d.abuse_reported_at IS NULL OR d.abuse_reviewed_at IS NOT NULL) LIMIT 500)
				 RETURNING user_id`,
			)
			.bind(at),
	]);
	const counts = new Map<string, number>();
	for (const { user_id } of warned!.results) counts.set(user_id, (counts.get(user_id) ?? 0) + 1);
	return {
		deleted: deleted!.results.length,
		notices: [...counts].map(([userId, n]) => ({
			userId,
			message: {
				title: `${n === 1 ? "A closed debt" : `${n} closed debts`} will be deleted in ${NOTICE_DAYS} days`,
				body: "You can download a copy, or keep closed debts longer.",
				url: "/account",
				tag: "retention",
			},
		})),
	};
}

/** Closed debts the user has been told will go, with the day they go. For the briefing. */
export async function listDeletingSoon(db: D1Database, userId: string) {
	const { results } = await db
		.prepare(
			`SELECT d.id AS debtId, d.counterparty_name AS counterpartyName, d.note,
			   date(max(${DUE}, datetime(d.deletion_warned_at, '+${NOTICE_DAYS} days'))) AS deletesOn
			 FROM debts d JOIN users u ON u.id = d.user_id
			 WHERE d.user_id = ? AND d.closed_at IS NOT NULL AND d.deletion_warned_at IS NOT NULL
			 ORDER BY deletesOn LIMIT 50`,
		)
		.bind(userId)
		.all<{ debtId: string; counterpartyName: string; note: string | null; deletesOn: string }>();
	return results;
}

/** Changes how long closed debts are kept. Notices given under the old period no longer hold. */
export async function setRetention(db: D1Database, userId: string, months: number): Promise<void> {
	if (![3, 12, 36].includes(months)) {
		throw new DomainError("Closed debts can be kept for 3, 12 or 36 months.");
	}
	await db.batch([
		db
			.prepare(
				`UPDATE debts SET deletion_warned_at = NULL WHERE user_id = ?1
				   AND (SELECT retention_months FROM users WHERE id = ?1) <> ?2`,
			)
			.bind(userId, months),
		db.prepare("UPDATE users SET retention_months = ?2 WHERE id = ?1").bind(userId, months),
	]);
}
