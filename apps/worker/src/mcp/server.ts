import { HOST } from "../site.ts";
import { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { getUser, updateUser, type User } from "../db/users.ts";
import { payDetails } from "../core/pay.ts";
import { countSubscriptions } from "../core/push.ts";
import { setRetention } from "../core/retention.ts";
import { registerCard } from "./card.ts";
import { registerDataTools } from "./data-tools.ts";
import { registerDebtTools } from "./debt-tools.ts";
import { registerReminderTools } from "./reminder-tools.ts";
import {
	CHANGES,
	READS,
	LANGUAGE,
	requireWrite,
	result,
	userId,
	type ToolContext,
} from "./context.ts";

export type { AuthProps } from "./context.ts";

/**
 * What the assistant needs to know to use the tools. Facts about Indebtio, not
 * rules for how the assistant behaves: the app directories refuse those.
 */
const INSTRUCTIONS = `Indebtio keeps track of money people owe the user, and money the user owes others. It records what both people say and never decides who is right. It doesn't collect debts, move money or contact anyone.

First use. get_account shows whether the home currency and timezone are set; update_account saves them. Totals and reminder times depend on them.

What's new. get_briefing has everything waiting for the user, across all debts.

Dates. Every result has "now": today's date, weekday and timezone where the user lives. Dates in tool calls are YYYY-MM-DD, counted from there.

Finding debts. Tools that act on a debt take its debtId or, instead, person: the other person's name as the user says it. If several debts match, the error lists them so the user can choose.

Repeats. create_debt and record_payment take a requestId, any unique string. A retry with the same requestId records nothing twice. confirmDuplicate is for when a tool warned of a repeat and the user says it's really a second one.

Reminders. schedule_reminder stores a message the user has approved. When it comes due, the user gets a push notification and the message waits in get_briefing, ready to send from their own chat app. mark_reminder_sent records that they sent it.

Text for the other person. Messages, notes and reasons appear on the debt page or are sent by the user, so the user sees them before they're saved. They're factual and kind, without threats, pressure or legal language.

Language. Indebtio's pages, results and errors are in English. Names, notes and messages can be in any language. ${LANGUAGE.relaying}

People. get_person shows how the user stands with one person across all their debts. spread_payment records one payment that covers several of them. split_bill turns a bill the user paid into one debt per person.

Paying. Indebtio doesn't move money. A debt page can show how to pay the user (bank account, payment link); the user sets that themselves on ${HOST}/account/pay.

Deleting. delete_debt removes one debt for good. Only the user can delete the whole account, on ${HOST}/account, where they can also download everything.

nextSteps in a result are suggestions based on the state of the debt, most important first. What the user wants comes before them.`;

function accountView(user: User) {
	return {
		displayName: user.display_name,
		homeCurrency: user.home_currency,
		timezone: user.timezone,
		retentionMonths: user.retention_months,
		paymentDetailsSet: payDetails(user) !== null,
		createdAt: user.created_at,
		onboardingComplete: Boolean(user.home_currency && user.timezone),
	};
}

const currencyCodes = new Set(Intl.supportedValuesOf("currency"));
const timeZones = new Set(Intl.supportedValuesOf("timeZone"));

/** A fresh server per request: the handler is stateless, all state lives in D1. */
export function createServer(): McpServer {
	const server = new McpServer(
		{ name: "Indebtio", version: "1.1.0" },
		{ instructions: INSTRUCTIONS },
	);
	registerTools(server);
	registerCard(server);
	return server;
}

/** Every tool. The REST API (src/api) runs these too. */
export function registerTools(server: McpServer): void {
	server.registerTool(
		"get_account",
		{
			title: "Get account",
			description: `Returns the signed-in user's Indebtio account: name, home currency, timezone, how long closed debts are kept, and on how many devices push notifications are on. paymentDetailsSet tells whether debt pages show how to pay the user; only the user can set that, on ${HOST}/account/pay. onboardingComplete is false until currency and timezone are set.`,
			inputSchema: z.object({}),
			annotations: READS,
		},
		async () => {
			const user = await getUser(env.DB, userId());
			if (!user) throw new Error("Account not found");
			const devices = await countSubscriptions(env.DB, user.id);
			return result({ ...accountView(user), notificationDevices: devices }, user);
		},
	);

	server.registerTool(
		"update_account",
		{
			title: "Update account",
			description:
				"Updates the user's account settings. Ask the user before changing anything. Home currency is used for totals; timezone decides when reminders arrive (9:00 local time by default).",
			inputSchema: z.object({
				displayName: z
					.string()
					.trim()
					.min(1)
					.max(60)
					.optional()
					.describe("The name shown to people the user shares debts with"),
				homeCurrency: z
					.string()
					.toUpperCase()
					.refine((code) => currencyCodes.has(code), "Not an ISO 4217 currency code")
					.optional()
					.describe("ISO 4217 code, e.g. EUR, USD, GBP"),
				timezone: z
					.string()
					.refine((zone) => timeZones.has(zone), "Not an IANA timezone")
					.optional()
					.describe("IANA timezone, e.g. Europe/Copenhagen"),
				retentionMonths: z
					.union([z.literal(3), z.literal(12), z.literal(36)])
					.optional()
					.describe("Months to keep closed debts before automatic deletion"),
			}),
			annotations: { ...CHANGES, idempotentHint: true },
		},
		async (input, context: ToolContext) => {
			await requireWrite(context);
			if (input.retentionMonths) await setRetention(env.DB, userId(), input.retentionMonths);
			const user = await updateUser(env.DB, userId(), {
				display_name: input.displayName,
				home_currency: input.homeCurrency,
				timezone: input.timezone,
			});
			if (!user) throw new Error("Account not found");
			return result(accountView(user), user);
		},
	);

	registerDebtTools(server);
	registerReminderTools(server);
	registerDataTools(server);
}
