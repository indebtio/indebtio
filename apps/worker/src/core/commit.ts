/**
 * Runs a change as one transaction. The rules in migrations/0004_money_rules.sql and 0005
 * refuse it if another request changed the debt since the app checked it; the
 * person then gets a plain message instead of a database error.
 */
import { DomainError } from "./errors.ts";

const REFUSALS: [code: string, message: string][] = [
	["money_rule:debt_closed", "This debt was just closed, so nothing was changed."],
	[
		"money_rule:overpaid",
		"That's more than what's left to pay: the balance just changed. Look at the debt again.",
	],
	["money_rule:payment_decided", "This payment was already confirmed or rejected."],
	["money_rule:payment_undone", "This payment was already undone."],
	["money_rule:undo_closed", "This debt was just closed, so the payment wasn't undone."],
	[
		"money_rule:below_paid",
		"The total can't be less than what's already been paid, and a payment was just recorded. Look at the debt again.",
	],
	// recordPayment leaves out the amount if the same payment was just recorded.
	[
		"NOT NULL constraint failed: payments.amount_minor",
		"This looks like a repeat: the same payment was recorded at the same moment, so this one wasn't. If the user means a second payment, call again with confirmDuplicate: true. Otherwise there's nothing to do.",
	],
	// reportPayment leaves out the status if the other person just reported the same payment.
	[
		"NOT NULL constraint failed: payments.status",
		"You reported this payment a moment ago, so it wasn't added again. If this is a second one, say so in the note.",
	],
	// createDebt leaves out the currency if the same debt was just recorded.
	[
		"NOT NULL constraint failed: debts.currency",
		"This looks like a repeat: the same debt was recorded at the same moment, so this one wasn't. If the user means a separate, second debt, call again with confirmDuplicate: true. Otherwise there's nothing to do.",
	],
	// replyToDebtor sets the status to NULL if the plan is no longer the proposed one.
	[
		"NOT NULL constraint failed: payment_plans.status",
		"The other person just changed their plan, so nothing was answered. Look at the debt again.",
	],
	// updateDebt sets a corrected total to NULL if the total isn't the one it read.
	[
		"NOT NULL constraint failed: debts.amount_minor",
		"The total just changed, so the correction wasn't made. Look at the debt again.",
	],
];

export async function commit(db: D1Database, statements: D1PreparedStatement[]): Promise<void> {
	try {
		await db.batch(statements);
	} catch (error) {
		const refusal = REFUSALS.find(([code]) => String(error).includes(code));
		throw refusal ? new DomainError(refusal[1]) : error;
	}
}
