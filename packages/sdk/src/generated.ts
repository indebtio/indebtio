// Made by scripts/generate.mjs from openapi.json. Don't edit it by hand.

export type WebhookCreated = {
	webhook: {
		id: string;
		url: string;
		events: Array<"payment.reported" | "plan.proposed" | "debt.acknowledged" | "debt.disputed" | "message.created" | "reminder.due">;
		/** For checking signatures. Shown once */
		secret: string;
	};
};

export type Webhooks = {
	webhooks: Array<{
		id: string;
		url: string;
		events: Array<"payment.reported" | "plan.proposed" | "debt.acknowledged" | "debt.disputed" | "message.created" | "reminder.due">;
		/** ISO 8601 date and time, UTC */
		createdAt: string;
		/** Given up on in the last week */
		failedDeliveries: number;
		lastResult: string | null;
	}>;
};

export type WebhookDeleted = {
	deleted: boolean;
};

export type Account = {
	displayName: string;
	homeCurrency: string | null;
	timezone: string | null;
	retentionMonths: number;
	/** Whether debt pages show how to pay you */
	paymentDetailsSet: boolean;
	/** ISO 8601 date and time, UTC */
	createdAt: string;
	onboardingComplete: boolean;
	notificationDevices?: number;
};

export type Briefing = {
	/** When the assistant last asked; the API doesn't change it */
	since: string | null;
	/** YYYY-MM-DD */
	today: string;
	remindersDue: Array<{
		nudgeId: string;
		debtId: string;
		direction: "owed_to_me" | "owed_by_me";
		counterpartyName: string;
		balance: string;
		/** ISO 8601 date and time, UTC */
		dueAt: string;
		text: string;
		linkMissing: boolean;
	}>;
	news: Array<{
		type: string;
		by: "creditor" | "debtor" | "system";
		/** ISO 8601 date and time, UTC */
		at: string;
		details: Record<string, unknown>;
		debtId: string;
		counterpartyName: string;
	}>;
	newMessages: Array<{
		from: string;
		kind: string;
		text: string;
		/** ISO 8601 date and time, UTC */
		at: string;
		debtId: string;
	}>;
	paymentsToConfirm: Array<{
		id: string;
		reportedBy: "creditor" | "debtor";
		amount: {
			/** Decimal, e.g. 200.50 */
			amount: string;
			currency: string;
		};
		/** In the debt's currency, if the payment was in another */
		countsAs?: {
			/** Decimal, e.g. 200.50 */
			amount: string;
			currency: string;
		};
		exchangeRate?: number;
		/** YYYY-MM-DD */
		paidOn: string;
		note: string | null;
		/** Who wrote the note */
		noteFrom: "user" | "other_person" | null;
		status: "pending" | "confirmed" | "rejected" | "undone";
		/** ISO 8601 date and time, UTC */
		reportedAt: string;
		decidedAt: string | null;
		undoneAt: string | null;
		debtId: string;
		counterpartyName: string;
	}>;
	plansToAnswer: Array<{
		planId: string;
		debtId: string;
		counterpartyName: string;
		installment: string;
		currency: string;
		interval: string;
		/** YYYY-MM-DD */
		startOn: string;
	}>;
	disputed: Array<{
		debtId: string;
		direction: "owed_to_me" | "owed_by_me";
		counterpartyName: string;
		balance: string;
		dueOn: string | null;
	}>;
	overdue: Array<{
		debtId: string;
		direction: "owed_to_me" | "owed_by_me";
		counterpartyName: string;
		balance: string;
		dueOn: string | null;
	}>;
	dueThisWeek: Array<{
		debtId: string;
		direction: "owed_to_me" | "owed_by_me";
		counterpartyName: string;
		balance: string;
		dueOn: string | null;
	}>;
	totals: Array<{
		currency: string;
		owedToMe: string;
		owedByMe: string;
		net: string;
	}>;
	deletingSoon: Array<{
		debtId: string;
		counterpartyName: string;
		note: string | null;
		/** YYYY-MM-DD */
		deletesOn: string;
	}>;
	homeEstimate: {
		currency: string;
		owedToMe: string;
		owedByMe: string;
		net: string;
		/** YYYY-MM-DD */
		ratesFrom: string;
		leftOut: Array<string>;
	} | null;
	openDebts: number;
};

export type DebtDetail = {
	id: string;
	direction: "owed_to_me" | "owed_by_me";
	counterpartyName: string;
	amount: {
		/** Decimal, e.g. 200.50 */
		amount: string;
		currency: string;
	};
	paid: {
		/** Decimal, e.g. 200.50 */
		amount: string;
		currency: string;
	};
	balance: {
		/** Decimal, e.g. 200.50 */
		amount: string;
		currency: string;
	};
	balanceText: string;
	/** YYYY-MM-DD */
	lentOn: string;
	dueOn: string | null;
	overdue: boolean;
	note: string | null;
	/** open, disputed, settled, forgiven or written_off */
	status: string;
	closeReason: string | null;
	closedAt: string | null;
	hasDebtPage: boolean;
	/** ISO 8601 date and time, UTC */
	createdAt: string;
	payments: Array<{
		id: string;
		reportedBy: "creditor" | "debtor";
		amount: {
			/** Decimal, e.g. 200.50 */
			amount: string;
			currency: string;
		};
		/** In the debt's currency, if the payment was in another */
		countsAs?: {
			/** Decimal, e.g. 200.50 */
			amount: string;
			currency: string;
		};
		exchangeRate?: number;
		/** YYYY-MM-DD */
		paidOn: string;
		note: string | null;
		/** Who wrote the note */
		noteFrom: "user" | "other_person" | null;
		status: "pending" | "confirmed" | "rejected" | "undone";
		/** ISO 8601 date and time, UTC */
		reportedAt: string;
		decidedAt: string | null;
		undoneAt: string | null;
	}>;
	plan: {
		id: string;
		status: string;
		installment: {
			/** Decimal, e.g. 200.50 */
			amount: string;
			currency: string;
		};
		interval: string;
		/** YYYY-MM-DD */
		startOn: string;
		/** ISO 8601 date and time, UTC */
		proposedAt: string;
		decidedAt: string | null;
		installments?: Array<{
			/** YYYY-MM-DD */
			dueOn: string;
			amount: string;
			paid: string;
			status: string;
		}>;
	} | null;
	proposedPlan: {
		id: string;
		status: string;
		installment: {
			/** Decimal, e.g. 200.50 */
			amount: string;
			currency: string;
		};
		interval: string;
		/** YYYY-MM-DD */
		startOn: string;
		/** ISO 8601 date and time, UTC */
		proposedAt: string;
		decidedAt: string | null;
		installments?: Array<{
			/** YYYY-MM-DD */
			dueOn: string;
			amount: string;
			paid: string;
			status: string;
		}>;
	} | null;
	messages: Array<{
		from: "creditor" | "debtor";
		kind: string;
		text: string;
		/** ISO 8601 date and time, UTC */
		at: string;
	}>;
	timeline: Array<{
		type: string;
		by: "creditor" | "debtor" | "system";
		/** ISO 8601 date and time, UTC */
		at: string;
		details: Record<string, unknown>;
	}>;
};

export type Debt = {
	debt: {
		id: string;
		direction: "owed_to_me" | "owed_by_me";
		counterpartyName: string;
		amount: {
			/** Decimal, e.g. 200.50 */
			amount: string;
			currency: string;
		};
		paid: {
			/** Decimal, e.g. 200.50 */
			amount: string;
			currency: string;
		};
		balance: {
			/** Decimal, e.g. 200.50 */
			amount: string;
			currency: string;
		};
		balanceText: string;
		/** YYYY-MM-DD */
		lentOn: string;
		dueOn: string | null;
		overdue: boolean;
		note: string | null;
		/** open, disputed, settled, forgiven or written_off */
		status: string;
		closeReason: string | null;
		closedAt: string | null;
		hasDebtPage: boolean;
		/** ISO 8601 date and time, UTC */
		createdAt: string;
	};
};

export type DebtCreated = {
	debt: {
		id: string;
		direction: "owed_to_me" | "owed_by_me";
		counterpartyName: string;
		amount: {
			/** Decimal, e.g. 200.50 */
			amount: string;
			currency: string;
		};
		paid: {
			/** Decimal, e.g. 200.50 */
			amount: string;
			currency: string;
		};
		balance: {
			/** Decimal, e.g. 200.50 */
			amount: string;
			currency: string;
		};
		balanceText: string;
		/** YYYY-MM-DD */
		lentOn: string;
		dueOn: string | null;
		overdue: boolean;
		note: string | null;
		/** open, disputed, settled, forgiven or written_off */
		status: string;
		closeReason: string | null;
		closedAt: string | null;
		hasDebtPage: boolean;
		/** ISO 8601 date and time, UTC */
		createdAt: string;
	};
	share: {
		link: string;
		code: string;
		note: string;
	} | null;
};

export type DebtDeleted = {
	deleted: {
		id: string;
		direction: "owed_to_me" | "owed_by_me";
		counterpartyName: string;
		amount: {
			/** Decimal, e.g. 200.50 */
			amount: string;
			currency: string;
		};
		paid: {
			/** Decimal, e.g. 200.50 */
			amount: string;
			currency: string;
		};
		balance: {
			/** Decimal, e.g. 200.50 */
			amount: string;
			currency: string;
		};
		balanceText: string;
		/** YYYY-MM-DD */
		lentOn: string;
		dueOn: string | null;
		overdue: boolean;
		note: string | null;
		/** open, disputed, settled, forgiven or written_off */
		status: string;
		closeReason: string | null;
		closedAt: string | null;
		hasDebtPage: boolean;
		/** ISO 8601 date and time, UTC */
		createdAt: string;
	};
};

export type Debts = {
	debts: Array<{
		id: string;
		direction: "owed_to_me" | "owed_by_me";
		counterpartyName: string;
		amount: {
			/** Decimal, e.g. 200.50 */
			amount: string;
			currency: string;
		};
		paid: {
			/** Decimal, e.g. 200.50 */
			amount: string;
			currency: string;
		};
		balance: {
			/** Decimal, e.g. 200.50 */
			amount: string;
			currency: string;
		};
		balanceText: string;
		/** YYYY-MM-DD */
		lentOn: string;
		dueOn: string | null;
		overdue: boolean;
		note: string | null;
		/** open, disputed, settled, forgiven or written_off */
		status: string;
		closeReason: string | null;
		closedAt: string | null;
		hasDebtPage: boolean;
		/** ISO 8601 date and time, UTC */
		createdAt: string;
		homeBalance?: {
			/** Decimal, e.g. 200.50 */
			amount: string;
			currency: string;
		};
	}>;
	/** How many match. For more than are here, ask again with offset */
	total: number;
	homeRatesFrom: string | null;
};

export type Share = {
	share: {
		link: string;
		code: string;
		note: string;
	};
};

export type BillSplit = {
	total: {
		/** Decimal, e.g. 200.50 */
		amount: string;
		currency: string;
	};
	userShare: {
		/** Decimal, e.g. 200.50 */
		amount: string;
		currency: string;
	};
	debts: Array<{
		debt: {
			id: string;
			direction: "owed_to_me" | "owed_by_me";
			counterpartyName: string;
			amount: {
				/** Decimal, e.g. 200.50 */
				amount: string;
				currency: string;
			};
			paid: {
				/** Decimal, e.g. 200.50 */
				amount: string;
				currency: string;
			};
			balance: {
				/** Decimal, e.g. 200.50 */
				amount: string;
				currency: string;
			};
			balanceText: string;
			/** YYYY-MM-DD */
			lentOn: string;
			dueOn: string | null;
			overdue: boolean;
			note: string | null;
			/** open, disputed, settled, forgiven or written_off */
			status: string;
			closeReason: string | null;
			closedAt: string | null;
			hasDebtPage: boolean;
			/** ISO 8601 date and time, UTC */
			createdAt: string;
		};
		share: {
			link: string;
			code: string;
			note: string;
		} | null;
	}>;
};

export type Person = {
	name: string;
	totals: Array<{
		currency: string;
		owedToMe: string;
		owedByMe: string;
		net: string;
	}>;
	homeEstimate: {
		currency: string;
		owedToMe: string;
		owedByMe: string;
		net: string;
		/** YYYY-MM-DD */
		ratesFrom: string;
		leftOut: Array<string>;
	} | null;
	debts: Array<{
		id: string;
		direction: "owed_to_me" | "owed_by_me";
		counterpartyName: string;
		amount: {
			/** Decimal, e.g. 200.50 */
			amount: string;
			currency: string;
		};
		paid: {
			/** Decimal, e.g. 200.50 */
			amount: string;
			currency: string;
		};
		balance: {
			/** Decimal, e.g. 200.50 */
			amount: string;
			currency: string;
		};
		balanceText: string;
		/** YYYY-MM-DD */
		lentOn: string;
		dueOn: string | null;
		overdue: boolean;
		note: string | null;
		/** open, disputed, settled, forgiven or written_off */
		status: string;
		closeReason: string | null;
		closedAt: string | null;
		hasDebtPage: boolean;
		/** ISO 8601 date and time, UTC */
		createdAt: string;
	}>;
	closedDebts: number;
};

export type PaymentSpread = {
	name: string;
	amount: {
		/** Decimal, e.g. 200.50 */
		amount: string;
		currency: string;
	};
	payments: Array<{
		id: string;
		reportedBy: "creditor" | "debtor";
		amount: {
			/** Decimal, e.g. 200.50 */
			amount: string;
			currency: string;
		};
		/** In the debt's currency, if the payment was in another */
		countsAs?: {
			/** Decimal, e.g. 200.50 */
			amount: string;
			currency: string;
		};
		exchangeRate?: number;
		/** YYYY-MM-DD */
		paidOn: string;
		note: string | null;
		/** Who wrote the note */
		noteFrom: "user" | "other_person" | null;
		status: "pending" | "confirmed" | "rejected" | "undone";
		/** ISO 8601 date and time, UTC */
		reportedAt: string;
		decidedAt: string | null;
		undoneAt: string | null;
		debtId: string;
	}>;
	debts: Array<{
		id: string;
		direction: "owed_to_me" | "owed_by_me";
		counterpartyName: string;
		amount: {
			/** Decimal, e.g. 200.50 */
			amount: string;
			currency: string;
		};
		paid: {
			/** Decimal, e.g. 200.50 */
			amount: string;
			currency: string;
		};
		balance: {
			/** Decimal, e.g. 200.50 */
			amount: string;
			currency: string;
		};
		balanceText: string;
		/** YYYY-MM-DD */
		lentOn: string;
		dueOn: string | null;
		overdue: boolean;
		note: string | null;
		/** open, disputed, settled, forgiven or written_off */
		status: string;
		closeReason: string | null;
		closedAt: string | null;
		hasDebtPage: boolean;
		/** ISO 8601 date and time, UTC */
		createdAt: string;
	}>;
};

export type Payment = {
	payment: {
		id: string;
		reportedBy: "creditor" | "debtor";
		amount: {
			/** Decimal, e.g. 200.50 */
			amount: string;
			currency: string;
		};
		/** In the debt's currency, if the payment was in another */
		countsAs?: {
			/** Decimal, e.g. 200.50 */
			amount: string;
			currency: string;
		};
		exchangeRate?: number;
		/** YYYY-MM-DD */
		paidOn: string;
		note: string | null;
		/** Who wrote the note */
		noteFrom: "user" | "other_person" | null;
		status: "pending" | "confirmed" | "rejected" | "undone";
		/** ISO 8601 date and time, UTC */
		reportedAt: string;
		decidedAt: string | null;
		undoneAt: string | null;
	};
	debt: {
		id: string;
		direction: "owed_to_me" | "owed_by_me";
		counterpartyName: string;
		amount: {
			/** Decimal, e.g. 200.50 */
			amount: string;
			currency: string;
		};
		paid: {
			/** Decimal, e.g. 200.50 */
			amount: string;
			currency: string;
		};
		balance: {
			/** Decimal, e.g. 200.50 */
			amount: string;
			currency: string;
		};
		balanceText: string;
		/** YYYY-MM-DD */
		lentOn: string;
		dueOn: string | null;
		overdue: boolean;
		note: string | null;
		/** open, disputed, settled, forgiven or written_off */
		status: string;
		closeReason: string | null;
		closedAt: string | null;
		hasDebtPage: boolean;
		/** ISO 8601 date and time, UTC */
		createdAt: string;
	};
};

export type Reminder = {
	reminder: {
		reminderId: string;
		debtId: string;
		counterpartyName: string;
		message: string;
		time: string;
		repeat: string;
		stopAfter: string;
		status: string;
		pausedBecause?: string;
		next: Record<string, unknown> | null;
	};
};

export type Reminders = {
	reminders: Array<{
		reminderId: string;
		debtId: string;
		counterpartyName: string;
		message: string;
		time: string;
		repeat: string;
		stopAfter: string;
		status: string;
		pausedBecause?: string;
		next: Record<string, unknown> | null;
	}>;
	due: Array<{
		nudgeId: string;
		debtId: string;
		direction: "owed_to_me" | "owed_by_me";
		counterpartyName: string;
		balance: string;
		/** ISO 8601 date and time, UTC */
		dueAt: string;
		text: string;
		linkMissing: boolean;
	}>;
};

export type Nudge = {
	nudgeId: string;
	status: string;
	sentAt: string | null;
};

export type ApiError = {
	error: {
		code: "unauthorized" | "read_only_key" | "invalid_request" | "not_found" | "not_possible" | "rate_limited" | "internal";
		message: string;
		issues?: Array<{
			path: string;
			message: string;
		}>;
	};
};

export type UpdateAccountInput = {
	/** The name shown to people the user shares debts with */
	displayName?: string;
	/** ISO 4217 code, e.g. EUR, USD, GBP */
	homeCurrency?: string;
	/** IANA timezone, e.g. Europe/Copenhagen */
	timezone?: string;
	/** Months to keep closed debts before automatic deletion */
	retentionMonths?: 3 | 12 | 36;
};

export type ListDebtsInput = {
	status?: "open" | "closed" | "all";
	direction?: "owed_to_me" | "owed_by_me";
	/** Matches part of the name */
	counterpartyName?: string;
	/** ISO 4217 code, e.g. EUR, USD, GBP */
	currency?: string;
	/** How many to skip; default 0 */
	offset?: number;
};

export type CreateDebtInput = {
	direction: "owed_to_me" | "owed_by_me";
	/** The other person's name as the user calls them, e.g. Tom. Nothing else about them is stored. */
	counterpartyName: string;
	/** Decimal amount in the debt's currency, e.g. "200" or "200.50" */
	amount: string | number;
	/** ISO 4217 code, e.g. EUR, USD, GBP */
	currency?: string;
	/** When the money was lent, as YYYY-MM-DD. Work it out from "now" in any result. */
	lentOn?: string;
	/** When it should be paid back, as YYYY-MM-DD. Work it out from "now" in any result. */
	dueOn?: string;
	/** What it was for, e.g. Concert tickets. Shown on the debt page, so keep it neutral and in the language the other person reads (the user's, unless told otherwise). */
	note?: string;
	/** A unique string you make up for this action. Reuse it if you retry the same call, so nothing is recorded twice. */
	requestId?: string;
	/** Only after the user confirms it's really a second one, when a tool warned of a repeat */
	confirmDuplicate?: boolean;
};

export type GetDebtInput = {
	debtId: string;
};

export type UpdateDebtInput = {
	debtId: string;
	/** A new name for the other person */
	rename?: string;
	note?: string;
	/** New due date (YYYY-MM-DD), or null to remove it */
	dueOn?: string | null;
	addAmount?: {
		/** Decimal amount in the debt's currency, e.g. "200" or "200.50" */
		amount: string | number;
		/** When it was lent, as YYYY-MM-DD. Work it out from "now" in any result. */
		on?: string;
		reason?: string;
	};
	correctTotal?: {
		/** The corrected total */
		amount: string | number;
		reason: string;
	};
	/** A unique string you make up for this action. Reuse it if you retry the same call, so nothing is recorded twice. */
	requestId?: string;
};

export type DeleteDebtInput = {
	debtId: string;
};

export type CloseDebtInput = {
	debtId: string;
	outcome: "settled" | "forgiven" | "written_off";
	reason?: string;
};

export type RegenerateAccessInput = {
	debtId: string;
};

export type ReplyInput = {
	debtId: string;
	message?: string;
	plan?: "accept" | "decline";
	/** Needed with plan: the id of the proposed plan the user saw */
	planId?: string;
	resolveDispute?: boolean;
	/** Only after the user confirms it's really a second one, when a tool warned of a repeat */
	confirmDuplicate?: boolean;
};

export type RecordPaymentInput = {
	debtId: string;
	/** Decimal amount in the debt's currency, e.g. "200" or "200.50" */
	amount: string | number;
	/** Defaults to the debt's currency */
	currency?: string;
	/** Only for a payment in another currency: what it counts for in the debt's currency, if the user says they agreed on an amount. Otherwise leave it out. */
	countsAs?: string | number;
	/** When it was paid, as YYYY-MM-DD. Work it out from "now" in any result. */
	paidOn?: string;
	/** e.g. bank transfer, cash */
	note?: string;
	/** A unique string you make up for this action. Reuse it if you retry the same call, so nothing is recorded twice. */
	requestId?: string;
	/** Only after the user confirms it's really a second one, when a tool warned of a repeat */
	confirmDuplicate?: boolean;
};

export type SplitBillInput = {
	/** The whole bill, e.g. "120" */
	total: string | number;
	/** ISO 4217 code, e.g. EUR, USD, GBP */
	currency?: string;
	/** Everyone who owes the user a share, without the user */
	people: Array<{
		/** The other person's name */
		name: string;
		/** What this person owes, if it isn't an equal share */
		amount?: string | number;
	}>;
	/** Whether the user also has a share of the bill. Default true. */
	includeUser?: boolean;
	/** When the user paid the bill, as YYYY-MM-DD. Work it out from "now" in any result. */
	lentOn?: string;
	/** When it should be paid back, as YYYY-MM-DD. Work it out from "now" in any result. */
	dueOn?: string;
	/** What it was for, e.g. Dinner on Friday. Everyone sees it on their page. */
	note?: string;
	/** A unique string you make up for this action. Reuse it if you retry the same call, so nothing is recorded twice. */
	requestId?: string;
	/** Only after the user confirms it's really a second one, when a tool warned of a repeat */
	confirmDuplicate?: boolean;
};

export type GetPersonInput = {
	person: string;
};

export type SpreadPaymentInput = {
	person: string;
	/** Who paid, needed only when both owe each other: owed_to_me if they paid the user, owed_by_me if the user paid them */
	direction?: "owed_to_me" | "owed_by_me";
	/** Decimal amount in the debt's currency, e.g. "200" or "200.50" */
	amount: string | number;
	/** Needed only when the debts are in several currencies */
	currency?: string;
	/** When it was paid, as YYYY-MM-DD. Work it out from "now" in any result. */
	paidOn?: string;
	/** e.g. bank transfer, cash */
	note?: string;
	/** A unique string you make up for this action. Reuse it if you retry the same call, so nothing is recorded twice. */
	requestId?: string;
	/** Only after the user confirms it's really a second one, when a tool warned of a repeat */
	confirmDuplicate?: boolean;
};

export type RespondToPaymentInput = {
	paymentId: string;
	decision: "confirm" | "reject";
	reason?: string;
};

export type UndoPaymentInput = {
	paymentId: string;
	/** Why, in neutral words, e.g. Entered twice */
	reason: string;
};

export type ScheduleReminderInput = {
	debtId: string;
	/** The message the user will send, drafted by you and approved by them. For money owed to the user, put {link} where the debt page link goes; it's filled in when the reminder comes due. If it follows a payment plan, {amount} becomes what's left of that installment. Kind, short and factual, no threats or pressure. The other person reads it, so it should be short, factual and kind, in the user's language unless they say the other person reads another one, and approved by the user first. */
	message: string;
	/** The first date, YYYY-MM-DD. Work it out from "now" in any result. Needed unless the reminder follows the payment plan. */
	on?: string;
	/** Time of day in the user's timezone, HH:MM between 08:00 and 21:00. Default 09:00. */
	time?: string;
	/** How often it repeats until the debt is paid. Leave it out for a one-off. */
	repeat?: {
		every: "week";
	} | {
		every: "month";
		/** Every N months; default 1 */
		count?: number;
	} | {
		every: "days";
		/** Every N days, at least 7 */
		count: number;
	} | {
		/** Follows the accepted payment plan: goes off for each installment that isn't paid yet */
		every: "installment";
		/** How many days before each due date; default 0, on the day itself */
		daysBefore?: number;
	};
	/** Stop after this many reminders. Leave out to continue until paid. */
	stopAfter?: number;
};

export type UpdateReminderInput = {
	reminderId: string;
	/** The message the user will send, drafted by you and approved by them. For money owed to the user, put {link} where the debt page link goes; it's filled in when the reminder comes due. If it follows a payment plan, {amount} becomes what's left of that installment. Kind, short and factual, no threats or pressure. The other person reads it, so it should be short, factual and kind, in the user's language unless they say the other person reads another one, and approved by the user first. */
	message?: string;
	/** The next date, YYYY-MM-DD */
	on?: string;
	/** Time of day in the user's timezone, HH:MM between 08:00 and 21:00. Default 09:00. */
	time?: string;
	/** New repeat, or null to make it a one-off */
	repeat?: {
		every: "week";
	} | {
		every: "month";
		/** Every N months; default 1 */
		count?: number;
	} | {
		every: "days";
		/** Every N days, at least 7 */
		count: number;
	} | {
		/** Follows the accepted payment plan: goes off for each installment that isn't paid yet */
		every: "installment";
		/** How many days before each due date; default 0, on the day itself */
		daysBefore?: number;
	} | null;
	stopAfter?: number | null;
	/** Cancel the reminder */
	cancel?: boolean;
};

export type MarkReminderSentInput = {
	nudgeId: string;
};

export type CreateWebhookInput = {
	/** Where to send events; https only */
	url: string;
	/** Leave it out for all events */
	events?: Array<"payment.reported" | "plan.proposed" | "debt.acknowledged" | "debt.disputed" | "message.created" | "reminder.due">;
};

export type DeleteWebhookInput = {
	webhookId: string;
};

export interface Operation {
	method: string;
	path: string;
	summary: string;
	required: string[];
	fields: Record<string, "string" | "number" | "boolean" | "json">;
}

export const operations = {
	getAccount: {
		method: "GET",
		path: "/account",
		summary: "Your account settings",
		required: [],
		fields: {  },
	},
	updateAccount: {
		method: "PATCH",
		path: "/account",
		summary: "Change your account settings",
		required: [],
		fields: { displayName: "string", homeCurrency: "string", timezone: "string", retentionMonths: "number" },
	},
	getBriefing: {
		method: "GET",
		path: "/briefing",
		summary: "What needs your attention, and totals",
		required: [],
		fields: {  },
	},
	listDebts: {
		method: "GET",
		path: "/debts",
		summary: "List debts (open ones by default)",
		required: [],
		fields: { status: "string", direction: "string", counterpartyName: "string", currency: "string", offset: "number" },
	},
	createDebt: {
		method: "POST",
		path: "/debts",
		summary: "Record a debt. The link and code are only in this answer",
		required: ["direction","counterpartyName","amount"],
		fields: { direction: "string", counterpartyName: "string", amount: "string", currency: "string", lentOn: "string", dueOn: "string", note: "string", requestId: "string", confirmDuplicate: "boolean" },
	},
	getDebt: {
		method: "GET",
		path: "/debts/{debtId}",
		summary: "One debt with its payments, messages and timeline",
		required: ["debtId"],
		fields: { debtId: "string" },
	},
	updateDebt: {
		method: "PATCH",
		path: "/debts/{debtId}",
		summary: "Change a debt, add to it or correct its total",
		required: ["debtId"],
		fields: { debtId: "string", rename: "string", note: "string", dueOn: "string", addAmount: "json", correctTotal: "json", requestId: "string" },
	},
	deleteDebt: {
		method: "DELETE",
		path: "/debts/{debtId}",
		summary: "Delete a debt and everything about it, for good",
		required: ["debtId"],
		fields: { debtId: "string" },
	},
	closeDebt: {
		method: "POST",
		path: "/debts/{debtId}/close",
		summary: "Close a debt as settled, forgiven or written off",
		required: ["debtId","outcome"],
		fields: { debtId: "string", outcome: "string", reason: "string" },
	},
	regenerateAccess: {
		method: "POST",
		path: "/debts/{debtId}/access",
		summary: "Make a new link and code. The old link stops working",
		required: ["debtId"],
		fields: { debtId: "string" },
	},
	reply: {
		method: "POST",
		path: "/debts/{debtId}/replies",
		summary: "Write on the debt page, answer a plan or end a dispute",
		required: ["debtId"],
		fields: { debtId: "string", message: "string", plan: "string", planId: "string", resolveDispute: "boolean", confirmDuplicate: "boolean" },
	},
	recordPayment: {
		method: "POST",
		path: "/debts/{debtId}/payments",
		summary: "Record a payment. It counts at once",
		required: ["debtId","amount"],
		fields: { debtId: "string", amount: "string", currency: "string", countsAs: "string", paidOn: "string", note: "string", requestId: "string", confirmDuplicate: "boolean" },
	},
	splitBill: {
		method: "POST",
		path: "/bills",
		summary: "Split a bill: one debt per person. The links and codes are only in this answer",
		required: ["total","people"],
		fields: { total: "string", currency: "string", people: "json", includeUser: "boolean", lentOn: "string", dueOn: "string", note: "string", requestId: "string", confirmDuplicate: "boolean" },
	},
	getPerson: {
		method: "GET",
		path: "/people/{person}",
		summary: "Every open debt with one person, and the net",
		required: ["person"],
		fields: { person: "string" },
	},
	spreadPayment: {
		method: "POST",
		path: "/people/{person}/payments",
		summary: "Record one payment over several debts with the same person",
		required: ["person","amount"],
		fields: { person: "string", direction: "string", amount: "string", currency: "string", paidOn: "string", note: "string", requestId: "string", confirmDuplicate: "boolean" },
	},
	respondToPayment: {
		method: "POST",
		path: "/payments/{paymentId}/respond",
		summary: "Confirm or reject a payment the other person reported",
		required: ["paymentId","decision"],
		fields: { paymentId: "string", decision: "string", reason: "string" },
	},
	undoPayment: {
		method: "POST",
		path: "/payments/{paymentId}/undo",
		summary: "Take back a payment recorded by mistake",
		required: ["paymentId","reason"],
		fields: { paymentId: "string", reason: "string" },
	},
	listReminders: {
		method: "GET",
		path: "/reminders",
		summary: "Scheduled reminders, and those due for you to send",
		required: [],
		fields: {  },
	},
	scheduleReminder: {
		method: "POST",
		path: "/debts/{debtId}/reminders",
		summary: "Schedule a reminder that you send yourself when it's due",
		required: ["debtId","message"],
		fields: { debtId: "string", message: "string", on: "string", time: "string", repeat: "json", stopAfter: "number" },
	},
	updateReminder: {
		method: "PATCH",
		path: "/reminders/{reminderId}",
		summary: "Change or cancel a reminder",
		required: ["reminderId"],
		fields: { reminderId: "string", message: "string", on: "string", time: "string", repeat: "json", stopAfter: "number", cancel: "boolean" },
	},
	markReminderSent: {
		method: "POST",
		path: "/nudges/{nudgeId}/sent",
		summary: "Say that you sent a due reminder",
		required: ["nudgeId"],
		fields: { nudgeId: "string" },
	},
	listWebhooks: {
		method: "GET",
		path: "/webhooks",
		summary: "Your webhooks, and how their last delivery went",
		required: [],
		fields: {  },
	},
	createWebhook: {
		method: "POST",
		path: "/webhooks",
		summary: "Get a signed POST when something happens. The secret is only in this answer",
		required: ["url"],
		fields: { url: "string", events: "json" },
	},
	deleteWebhook: {
		method: "DELETE",
		path: "/webhooks/{webhookId}",
		summary: "Delete a webhook",
		required: ["webhookId"],
		fields: { webhookId: "string" },
	},
	exportData: {
		method: "GET",
		path: "/export",
		summary: "Everything stored about your debts",
		required: [],
		fields: {  },
	},
} satisfies Record<string, Operation>;

export type OperationId = keyof typeof operations;

export abstract class Operations {
	protected abstract request<T>(id: OperationId, input?: object): Promise<T>;

	/** Your account settings */
	getAccount(): Promise<Account> {
		return this.request("getAccount");
	}

	/** Change your account settings */
	updateAccount(input: UpdateAccountInput = {}): Promise<Account> {
		return this.request("updateAccount", input);
	}

	/** What needs your attention, and totals */
	getBriefing(): Promise<Briefing> {
		return this.request("getBriefing");
	}

	/** List debts (open ones by default) */
	listDebts(input: ListDebtsInput = {}): Promise<Debts> {
		return this.request("listDebts", input);
	}

	/** Record a debt. The link and code are only in this answer */
	createDebt(input: CreateDebtInput): Promise<DebtCreated> {
		return this.request("createDebt", input);
	}

	/** One debt with its payments, messages and timeline */
	getDebt(input: GetDebtInput): Promise<DebtDetail> {
		return this.request("getDebt", input);
	}

	/** Change a debt, add to it or correct its total */
	updateDebt(input: UpdateDebtInput): Promise<Debt> {
		return this.request("updateDebt", input);
	}

	/** Delete a debt and everything about it, for good */
	deleteDebt(input: DeleteDebtInput): Promise<DebtDeleted> {
		return this.request("deleteDebt", input);
	}

	/** Close a debt as settled, forgiven or written off */
	closeDebt(input: CloseDebtInput): Promise<Debt> {
		return this.request("closeDebt", input);
	}

	/** Make a new link and code. The old link stops working */
	regenerateAccess(input: RegenerateAccessInput): Promise<Share> {
		return this.request("regenerateAccess", input);
	}

	/** Write on the debt page, answer a plan or end a dispute */
	reply(input: ReplyInput): Promise<Debt> {
		return this.request("reply", input);
	}

	/** Record a payment. It counts at once */
	recordPayment(input: RecordPaymentInput): Promise<Payment> {
		return this.request("recordPayment", input);
	}

	/** Split a bill: one debt per person. The links and codes are only in this answer */
	splitBill(input: SplitBillInput): Promise<BillSplit> {
		return this.request("splitBill", input);
	}

	/** Every open debt with one person, and the net */
	getPerson(input: GetPersonInput): Promise<Person> {
		return this.request("getPerson", input);
	}

	/** Record one payment over several debts with the same person */
	spreadPayment(input: SpreadPaymentInput): Promise<PaymentSpread> {
		return this.request("spreadPayment", input);
	}

	/** Confirm or reject a payment the other person reported */
	respondToPayment(input: RespondToPaymentInput): Promise<Payment> {
		return this.request("respondToPayment", input);
	}

	/** Take back a payment recorded by mistake */
	undoPayment(input: UndoPaymentInput): Promise<Payment> {
		return this.request("undoPayment", input);
	}

	/** Scheduled reminders, and those due for you to send */
	listReminders(): Promise<Reminders> {
		return this.request("listReminders");
	}

	/** Schedule a reminder that you send yourself when it's due */
	scheduleReminder(input: ScheduleReminderInput): Promise<Reminder> {
		return this.request("scheduleReminder", input);
	}

	/** Change or cancel a reminder */
	updateReminder(input: UpdateReminderInput): Promise<Reminder> {
		return this.request("updateReminder", input);
	}

	/** Say that you sent a due reminder */
	markReminderSent(input: MarkReminderSentInput): Promise<Nudge> {
		return this.request("markReminderSent", input);
	}

	/** Your webhooks, and how their last delivery went */
	listWebhooks(): Promise<Webhooks> {
		return this.request("listWebhooks");
	}

	/** Get a signed POST when something happens. The secret is only in this answer */
	createWebhook(input: CreateWebhookInput): Promise<WebhookCreated> {
		return this.request("createWebhook", input);
	}

	/** Delete a webhook */
	deleteWebhook(input: DeleteWebhookInput): Promise<WebhookDeleted> {
		return this.request("deleteWebhook", input);
	}

	/** Everything stored about your debts */
	exportData(): Promise<Record<string, unknown>> {
		return this.request("exportData");
	}
}
