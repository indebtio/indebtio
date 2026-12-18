/** One debt with everything around it: payments, plans, the thread and the timeline. */
import { debtView, getDebt, listEvents } from "./debts.ts";
import { eventView } from "./events.ts";
import { limitation } from "./limitation.ts";
import { listPayments, paymentView } from "./payments.ts";
import { listMessages, listPlans, messageView, planView } from "./thread.ts";

export async function debtDetail(
	db: D1Database,
	userId: string,
	debtId: string,
	timeZone?: string | null,
) {
	const debt = await getDebt(db, userId, debtId);
	const [payments, plans, messages, events] = await Promise.all([
		listPayments(db, debt.id),
		listPlans(db, debt.id),
		listMessages(db, debt.id),
		listEvents(db, debt.id),
	]);
	const accepted = plans.find((p) => p.status === "accepted");
	const proposed = plans.find((p) => p.status === "proposed");
	return {
		...debtView(debt, timeZone),
		limitation: limitation(
			debt,
			events.findLast((e) => e.type === "acknowledged")?.created_at ?? null,
			timeZone,
		),
		payments: payments.map((p) => paymentView(p, debt.currency)),
		plan: accepted ? planView(accepted, debt, payments) : null,
		proposedPlan: proposed ? planView(proposed, debt, payments) : null,
		messages: messages.map(messageView),
		timeline: events.map((e) => eventView(e, debt.currency)),
	};
}
