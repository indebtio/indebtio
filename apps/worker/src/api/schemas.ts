/**
 * What the REST API answers with. These describe the views in src/core for the
 * OpenAPI document; test/api.test.ts checks real answers against them.
 */
import { z } from "zod";
import { WEBHOOK_EVENTS } from "../core/webhooks.ts";

const when = z.string().describe("ISO 8601 date and time, UTC");
const day = z.string().describe("YYYY-MM-DD");
const money = z.object({
	amount: z.string().describe("Decimal, e.g. 200.50"),
	currency: z.string(),
});
const direction = z.enum(["owed_to_me", "owed_by_me"]);

export const account = z.object({
	displayName: z.string(),
	homeCurrency: z.string().nullable(),
	timezone: z.string().nullable(),
	retentionMonths: z.number(),
	paymentDetailsSet: z.boolean().describe("Whether debt pages show how to pay you"),
	createdAt: when,
	onboardingComplete: z.boolean(),
	notificationDevices: z.number().optional(),
});

export const debt = z.object({
	id: z.string(),
	direction,
	counterpartyName: z.string(),
	amount: money,
	paid: money,
	balance: money,
	balanceText: z.string(),
	lentOn: day,
	dueOn: day.nullable(),
	overdue: z.boolean(),
	note: z.string().nullable(),
	status: z.string().describe("open, disputed, settled, forgiven or written_off"),
	closeReason: z.string().nullable(),
	closedAt: when.nullable(),
	hasDebtPage: z.boolean(),
	createdAt: when,
});

export const payment = z.object({
	id: z.string(),
	reportedBy: z.enum(["creditor", "debtor"]),
	amount: money,
	countsAs: money.optional().describe("In the debt's currency, if the payment was in another"),
	exchangeRate: z.number().optional(),
	paidOn: day,
	note: z.string().nullable(),
	noteFrom: z.enum(["user", "other_person"]).nullable().describe("Who wrote the note"),
	status: z.enum(["pending", "confirmed", "rejected", "undone"]),
	reportedAt: when,
	decidedAt: when.nullable(),
	undoneAt: when.nullable(),
});

const plan = z.object({
	id: z.string(),
	status: z.string(),
	installment: money,
	interval: z.string(),
	startOn: day,
	proposedAt: when,
	decidedAt: when.nullable(),
	installments: z
		.array(z.object({ dueOn: day, amount: z.string(), paid: z.string(), status: z.string() }))
		.optional(),
});

const event = z.object({
	type: z.string(),
	by: z.enum(["creditor", "debtor", "system"]),
	at: when,
	details: z.record(z.string(), z.unknown()),
});

const message = z.object({
	from: z.enum(["creditor", "debtor"]),
	kind: z.string(),
	text: z.string(),
	at: when,
});

export const debtDetail = debt.extend({
	payments: z.array(payment),
	plan: plan.nullable(),
	proposedPlan: plan.nullable(),
	messages: z.array(message),
	timeline: z.array(event),
});

const share = z.object({ link: z.string(), code: z.string(), note: z.string() });

export const reminder = z.object({
	reminderId: z.string(),
	debtId: z.string(),
	counterpartyName: z.string(),
	message: z.string(),
	time: z.string(),
	repeat: z.string(),
	stopAfter: z.string(),
	status: z.string(),
	pausedBecause: z.string().optional(),
	next: z.record(z.string(), z.unknown()).nullable(),
});

const nudge = z.object({
	nudgeId: z.string(),
	debtId: z.string(),
	direction,
	counterpartyName: z.string(),
	balance: z.string(),
	dueAt: when,
	text: z.string(),
	linkMissing: z.boolean(),
});

const summary = z.object({
	debtId: z.string(),
	direction,
	counterpartyName: z.string(),
	balance: z.string(),
	dueOn: day.nullable(),
});
const total = { currency: z.string(), owedToMe: z.string(), owedByMe: z.string(), net: z.string() };

const homeEstimate = z
	.object({ ...total, ratesFrom: day, leftOut: z.array(z.string()) })
	.nullable();

export const briefing = z.object({
	since: when.nullable().describe("When the assistant last asked; the API doesn't change it"),
	today: day,
	remindersDue: z.array(nudge),
	news: z.array(event.extend({ debtId: z.string(), counterpartyName: z.string() })),
	newMessages: z.array(message.extend({ debtId: z.string(), from: z.string() })),
	paymentsToConfirm: z.array(payment.extend({ debtId: z.string(), counterpartyName: z.string() })),
	plansToAnswer: z.array(
		z.object({
			planId: z.string(),
			debtId: z.string(),
			counterpartyName: z.string(),
			installment: z.string(),
			currency: z.string(),
			interval: z.string(),
			startOn: day,
		}),
	),
	disputed: z.array(summary),
	overdue: z.array(summary),
	dueThisWeek: z.array(summary),
	totals: z.array(z.object(total)),
	deletingSoon: z.array(
		z.object({
			debtId: z.string(),
			counterpartyName: z.string(),
			note: z.string().nullable(),
			deletesOn: day,
		}),
	),
	homeEstimate,
	openDebts: z.number(),
});

const webhook = z.object({
	id: z.string(),
	url: z.string(),
	events: z.array(z.enum(WEBHOOK_EVENTS)),
});

export const webhookInput = z.strictObject({
	url: z.string().max(2000).describe("Where to send events; https only"),
	events: z.array(z.enum(WEBHOOK_EVENTS)).min(1).optional().describe("Leave it out for all events"),
});

export const results = {
	webhookCreated: z.object({
		webhook: webhook.extend({ secret: z.string().describe("For checking signatures. Shown once") }),
	}),
	webhooks: z.object({
		webhooks: z.array(
			webhook.extend({
				createdAt: when,
				failedDeliveries: z.number().describe("Given up on in the last week"),
				lastResult: z.string().nullable(),
			}),
		),
	}),
	webhookDeleted: z.object({ deleted: z.boolean() }),
	account,
	briefing,
	debtDetail,
	debt: z.object({ debt }),
	debtCreated: z.object({ debt, share: share.nullable() }),
	debtDeleted: z.object({ deleted: debt }),
	debts: z.object({
		debts: z.array(debt.extend({ homeBalance: money.optional() })),
		total: z.number().describe("How many match. For more than are here, ask again with offset"),
		homeRatesFrom: day.nullable(),
	}),
	share: z.object({ share }),
	billSplit: z.object({
		total: money,
		userShare: money,
		debts: z.array(z.object({ debt, share: share.nullable() })),
	}),
	person: z.object({
		name: z.string(),
		totals: z.array(z.object(total)),
		homeEstimate,
		debts: z.array(debt),
		closedDebts: z.number(),
	}),
	paymentSpread: z.object({
		name: z.string(),
		amount: money,
		payments: z.array(payment.extend({ debtId: z.string() })),
		debts: z.array(debt),
	}),
	payment: z.object({ payment, debt }),
	reminder: z.object({ reminder }),
	reminders: z.object({ reminders: z.array(reminder), due: z.array(nudge) }),
	nudge: z.object({ nudgeId: z.string(), status: z.string(), sentAt: when.nullable() }),
};

export const error = z.object({
	error: z.object({
		code: z.enum([
			"unauthorized",
			"read_only_key",
			"invalid_request",
			"not_found",
			"not_possible",
			"rate_limited",
			"internal",
		]),
		message: z.string(),
		issues: z.array(z.object({ path: z.string(), message: z.string() })).optional(),
	}),
});
