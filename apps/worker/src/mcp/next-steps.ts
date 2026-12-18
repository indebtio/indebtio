/**
 * nextSteps: what the assistant should do or offer after a tool call, most
 * important first. Short instructions in results are followed more reliably
 * than long tool descriptions, and they can use the actual state of the debt.
 */
import type { getBriefing } from "../core/briefing.ts";
import { balanceMinor, OPEN_STATUSES, type DebtWithBalance } from "../core/debts.ts";
import type { debtDetail } from "../core/detail.ts";
import { formatMoney } from "../core/money.ts";
import type { PaymentRow } from "../core/payments.ts";
import type { ReminderRow } from "../core/reminders.ts";
import { LANGUAGE } from "./context.ts";

const balance = (debt: DebtWithBalance) => formatMoney(balanceMinor(debt), debt.currency);

export function afterCreate(debt: DebtWithBalance, shared: boolean, repeated: boolean): string[] {
	const name = debt.counterparty_name;
	if (repeated) {
		return [
			`This debt was already recorded by an earlier call with the same requestId; nothing new was recorded. The link and code were in that earlier result. If they're lost, use regenerate_access.`,
		];
	}
	const steps: string[] = [];
	if (shared) {
		steps.push(
			`Offer the user a short, friendly message for ${name} with the link and code from share, to send from their own chat app. ${LANGUAGE.drafting}`,
		);
	} else {
		steps.push(
			`Tell the user it's noted. Nothing is shared with ${name}: this one is just for the user.`,
		);
	}
	if (!debt.due_on) {
		steps.push(
			"If the user hasn't said when it should be paid back, you may ask once; set it with update_debt. It's fine to leave it open.",
		);
	}
	return steps;
}

export function afterPayment(debt: DebtWithBalance, repeated: boolean): string[] {
	const name = debt.counterparty_name;
	const steps: string[] = [];
	if (repeated) {
		steps.push(
			"This payment was already recorded by an earlier call with the same requestId; nothing new was recorded.",
		);
	}
	if (debt.status === "settled") {
		steps.push(
			debt.direction === "owed_to_me"
				? `The debt is paid in full and now settled. Tell the user. If they like, offer a short thank-you message for ${name}. ${LANGUAGE.drafting}`
				: `The user has paid ${name} back in full; the debt is settled. Tell the user.`,
		);
	} else {
		steps.push(`Tell the user what's left: ${balance(debt)}.`);
	}
	return steps;
}

export function afterResponse(debt: DebtWithBalance, payment: PaymentRow): string[] {
	const name = debt.counterparty_name;
	if (payment.status === "rejected") {
		return [
			`Offer the user a one-line message for ${name} saying the payment wasn't confirmed and that the reason is on the page. ${LANGUAGE.drafting}`,
		];
	}
	return afterPayment(debt, false);
}

export function afterUndo(debt: DebtWithBalance, reopened: boolean): string[] {
	const name = debt.counterparty_name;
	const steps = [
		`Tell the user the payment no longer counts${reopened ? ", so the debt is open again" : ""}. What's left: ${balance(debt)}. If it was recorded with a wrong amount or date, offer to record the right one with record_payment.`,
	];
	if (reopened) {
		steps.push(
			"Reminders may have ended when the debt was settled. Check list_reminders, and offer a new one only if the user wants it.",
		);
	}
	if (debt.direction === "owed_to_me") {
		steps.push(
			`The debt page shows the change and the reason. Offer the user a short, kind message so ${name} isn't surprised by it. ${LANGUAGE.drafting}`,
		);
	}
	return steps;
}

export function afterReply(debt: DebtWithBalance): string[] {
	return [
		`Indebtio doesn't notify ${debt.counterparty_name}. Offer the user a one-line message to send them, saying there's an answer on the debt page (the link they already have). ${LANGUAGE.drafting}`,
	];
}

/** After accepting a payment plan, with the debt's active reminder if it has one. */
export function afterPlan(debt: DebtWithBalance, reminder: ReminderRow | null): string {
	const name = debt.counterparty_name;
	if (reminder?.follows_plan) {
		return `The reminder for ${name} follows the new plan from now on. Read its message with list_reminders and check it still fits.`;
	}
	const how =
		"repeat {every: installment}, with {link} and, if the user likes, {amount} in the message";
	return reminder
		? `This debt has a reminder with its own dates. Offer to make it follow the plan instead, so the user is reminded of each unpaid installment: update_reminder with ${how}.`
		: `Offer to remind the user of each installment that isn't paid yet: schedule_reminder with ${how}. ${LANGUAGE.drafting}`;
}

export function afterClose(debt: DebtWithBalance): string[] {
	if (debt.direction !== "owed_to_me" || debt.status === "settled") return [];
	return [
		`If the user wants, offer a short message letting ${debt.counterparty_name} know it's ${debt.status === "forgiven" ? "forgiven" : "closed"}. The debt page shows it too. ${LANGUAGE.drafting}`,
	];
}

export function afterAccess(debt: DebtWithBalance): string[] {
	return [
		`The old link has stopped working. Offer the user a short message for ${debt.counterparty_name} with the new link and code. ${LANGUAGE.drafting}`,
	];
}

/** What's waiting on one debt. */
export function forDebt(detail: Awaited<ReturnType<typeof debtDetail>>): string[] {
	const name = detail.counterpartyName;
	const steps: string[] = [];
	for (const payment of detail.payments.filter((p) => p.status === "pending")) {
		steps.push(
			`${name} reported a payment of ${payment.amount.amount} ${payment.amount.currency} (paid ${payment.paidOn}). Ask the user whether they received it, then call respond_to_payment with paymentId ${payment.id}.`,
		);
	}
	if (detail.proposedPlan) {
		const plan = detail.proposedPlan;
		steps.push(
			`${name} suggested paying ${plan.installment.amount} ${plan.installment.currency} ${plan.interval.replaceAll("_", " ")} from ${plan.startOn}. Ask the user, then answer with reply_to_debtor (plan: accept or decline), with a short message if they like.`,
		);
	}
	if (detail.status === "disputed") {
		steps.push(
			`${name} says something's wrong; their reason is in messages. Go through it with the user without taking sides. Reply with reply_to_debtor, and set resolveDispute once they agree (correct the total with update_debt first if needed).`,
		);
	}
	if (
		detail.overdue &&
		OPEN_STATUSES.includes(detail.status) &&
		detail.direction === "owed_to_me"
	) {
		steps.push(
			`It was due ${detail.dueOn} and ${detail.balanceText} is still open. If the user wants, draft a kind, low-pressure nudge for ${name}. ${LANGUAGE.drafting}`,
		);
	}
	if (detail.overdue && detail.direction === "owed_by_me") {
		steps.push(
			`The user owes ${name} ${detail.balanceText}, due ${detail.dueOn}. Mention it gently.`,
		);
	}
	return steps;
}

/** The briefing's to-do list: things only the user can decide first, then things to offer. */
export function forBriefing(briefing: Awaited<ReturnType<typeof getBriefing>>): string[] {
	const steps: string[] = [];
	for (const n of briefing.remindersDue) {
		steps.push(
			n.linkMissing
				? `A reminder to ${n.counterpartyName} is due, but its debt page link can't be filled in (it was made before links were stored). Call regenerate_access for that debt, then give the user the message with the new link and code.`
				: n.direction === "owed_to_me"
					? `A reminder to ${n.counterpartyName} is due. Show the user the message to send (remindersDue, nudgeId ${n.nudgeId}) and offer to adjust it. Once they've sent it, call mark_reminder_sent.`
					: `The user asked to be reminded that they owe ${n.counterpartyName} ${n.balance}. Show them their note, then call mark_reminder_sent.`,
		);
	}
	const abuse = briefing.news.filter((n) => n.type === "abuse_report");
	if (abuse.length) {
		steps.push(
			`${abuse.map((n) => n.counterpartyName).join(", ")} reported the notes on their debt page as abusive. Tell the user plainly and calmly, without arguing for either side. What they wrote is private, so it isn't shown; don't guess at it, and don't suggest asking them about it. Indebtio will review it.`,
		);
	}
	for (const n of briefing.news.filter((n) => n.type === "abuse_reviewed")) {
		steps.push(
			n.details.reminders === "resumed"
				? `Indebtio reviewed the report about ${n.counterpartyName}'s debt page. Reminders on that debt can go on.`
				: `Indebtio reviewed the report about ${n.counterpartyName}'s debt page. Reminders on that debt stay paused. Tell the user plainly, and don't offer to draft more nudges to ${n.counterpartyName}.`,
		);
	}
	for (const p of briefing.paymentsToConfirm) {
		steps.push(
			`${p.counterpartyName} reported paying ${p.amount.amount} ${p.amount.currency}${p.countsAs ? ` (counts as ${p.countsAs.amount} ${p.countsAs.currency})` : ""} on ${p.paidOn}. Ask the user whether they received it, then call respond_to_payment with paymentId ${p.id}.`,
		);
	}
	for (const p of briefing.plansToAnswer) {
		steps.push(
			`${p.counterpartyName} suggested paying ${p.installment} ${p.currency} ${p.interval.replaceAll("_", " ")} from ${p.startOn}. Ask the user, then answer with reply_to_debtor (debtId ${p.debtId}).`,
		);
	}
	for (const d of briefing.disputed) {
		steps.push(
			`${d.counterpartyName} says something's wrong with their debt. Use get_debt (debtId ${d.debtId}) to read why, and go through it with the user without taking sides.`,
		);
	}
	if (briefing.newMessages.length) {
		steps.push(
			`Show the user the new messages (${[...new Set(briefing.newMessages.map((m) => m.from))].join(", ")}) and offer to reply with reply_to_debtor. ${LANGUAGE.relaying}`,
		);
	}
	const overdueToMe = briefing.overdue.filter((d) => d.direction === "owed_to_me");
	if (overdueToMe.length) {
		steps.push(
			`Past due: ${overdueToMe.map((d) => `${d.counterpartyName} (${d.balance}, due ${d.dueOn})`).join("; ")}. Offer to draft a kind, low-pressure nudge for any of them. ${LANGUAGE.drafting}`,
		);
	}
	const overdueByMe = briefing.overdue.filter((d) => d.direction === "owed_by_me");
	const dueByMe = briefing.dueThisWeek.filter((d) => d.direction === "owed_by_me");
	if (overdueByMe.length || dueByMe.length) {
		steps.push(
			`The user owes: ${[...overdueByMe, ...dueByMe].map((d) => `${d.counterpartyName} ${d.balance} (due ${d.dueOn})`).join("; ")}. Mention it gently.`,
		);
	}
	for (const d of briefing.limitationWarnings) {
		steps.push(
			d.daysLeft >= 0
				? `The debt with ${d.counterpartyName} (${d.balance}) may be too old to claim after about ${d.estimatedDate} (${d.basis} ${d.disclaimer}) Tell the user, always saying it's an estimate and not legal advice. If they want to keep it open, suggest a friendly message asking ${d.counterpartyName} to confirm the amount on the debt page ("That's right"), without mentioning deadlines. For anything more, they should ask a lawyer.`
				: `The debt with ${d.counterpartyName} (${d.balance}) may already be too old to claim, since about ${d.estimatedDate} (${d.basis} ${d.disclaimer}) If you haven't already, tell the user calmly, saying it's an estimate and not legal advice. They can still ask to be paid back, or close it.`,
		);
	}
	if (briefing.deletingSoon.length) {
		steps.push(
			`Closed debts that will be deleted automatically: ${briefing.deletingSoon.map((d) => `${d.counterpartyName} (on ${d.deletesOn})`).join("; ")}. Mention it once, and offer a copy (export_data) or to keep closed debts longer (update_account, retentionMonths).`,
		);
	}
	if (!steps.length) {
		steps.push(
			briefing.openDebts
				? "Nothing needs the user right now. Give a short summary of the totals."
				: "There are no open debts. Tell the user, briefly.",
		);
	}
	return steps;
}

/** After scheduling or changing a reminder. */
export function afterSchedule(
	reminder: {
		next: { date: string; time: string; timeZone: string } | null;
		counterpartyName: string;
	},
	devices: number,
): string[] {
	const when = reminder.next
		? `${reminder.next.date} at ${reminder.next.time} (${reminder.next.timeZone})`
		: "";
	const steps = [
		`Tell the user the first reminder is on ${when}. Indebtio won't contact ${reminder.counterpartyName}: it tells the user, who sends the message themselves.`,
	];
	steps.push(
		devices
			? `The user gets a push notification on ${devices === 1 ? "their device" : `${devices} devices`}; it opens a page with the message ready to copy or share.`
			: 'The user hasn\'t turned on notifications. Suggest they open indebt.io/account on their phone and tap "Turn on notifications" (on iPhone, first add indebt.io to the Home Screen from the Share menu). Without notifications, due reminders show up in get_briefing.',
	);
	return steps;
}
