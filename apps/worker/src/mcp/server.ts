import { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { getUser, updateUser, type User } from "../db/users.ts";
import { countSubscriptions } from "../core/push.ts";
import { setRetention } from "../core/retention.ts";
import { registerDataTools } from "./data-tools.ts";
import { registerDebtTools } from "./debt-tools.ts";
import { registerReminderTools } from "./reminder-tools.ts";
import { LANGUAGE, requireWrite, result, userId, type ToolContext } from "./context.ts";

export type { AuthProps } from "./context.ts";

const INSTRUCTIONS = `Indebtio keeps track of money people owe the user (and money the user owes others), and helps them send kind, respectful reminders. It never collects debts or takes legal action.

When a user connects for the first time, call get_account. If home currency, country or timezone are missing, ask the user and save them with update_account before anything else.

When the user asks what's new or how things stand, call get_briefing. Show amounts with their currency. Indebtio records what both people say and never decides who is right.

Dates. Every result has "now": today's date, weekday and timezone where the user lives. Use it to turn "yesterday", "last Friday" or "the 1st" into YYYY-MM-DD, and don't rely on your own idea of today. If a date could mean two things, ask.

Finding debts. Tools that act on a debt take its debtId or, instead, person: the other person's name as the user says it. If several debts match, the error lists them; ask the user which one, don't guess.

Repeats. When you record a debt or a payment, pass a requestId you make up (any unique string) and reuse it if you retry the same call, so nothing is recorded twice. If a tool says something looks like a repeat, check with the user before calling again with confirmDuplicate: true.

Reminders. Indebtio never contacts the other person. schedule_reminder stores a message the user approved; when it comes due, the user gets a push notification and the message waits in get_briefing, ready to send from their own chat app. Mark it sent with mark_reminder_sent once they have.

Deleting. delete_debt removes one debt for good. The whole account is deleted by the user on indebt.io/account, where they can also download everything; you can't do it for them.

Next steps. Many results include nextSteps: what to do or offer next, most important first. Follow them unless the user wants something else.

Language. Indebtio's results, errors and pages are in English, but the user doesn't have to be:
- Always talk to the user in the language they use with you. Translate Indebtio's results and errors into it; keep amounts, currencies, dates, names, links and codes exactly as given.
- Anything you draft for the other person (the message that goes with the link, replies on the debt page, notes and reasons they'll see) goes in the user's language too, unless the user says the other person reads another language. Don't ask about it every time; follow what the user said earlier in the conversation.
- The debt page itself is in English. If your message to the other person is in another language, you may add one short line saying the page is in English.
- ${LANGUAGE.relaying}

Tone. Anything for the other person is factual, kind and free of threats, pressure or legal language. Show it to the user before it's saved or sent.`;

function accountView(user: User) {
	return {
		displayName: user.display_name,
		homeCurrency: user.home_currency,
		country: user.country,
		timezone: user.timezone,
		retentionMonths: user.retention_months,
		createdAt: user.created_at,
		onboardingComplete: Boolean(user.home_currency && user.country && user.timezone),
	};
}

const currencyCodes = new Set(Intl.supportedValuesOf("currency"));
const timeZones = new Set(Intl.supportedValuesOf("timeZone"));

/** A fresh server per request: the handler is stateless, all state lives in D1. */
export function createServer(): McpServer {
	const server = new McpServer(
		{ name: "Indebtio", version: "0.1.0" },
		{ instructions: INSTRUCTIONS },
	);
	registerTools(server);
	return server;
}

/** Every tool. The REST API (src/api) runs these too. */
export function registerTools(server: McpServer): void {
	server.registerTool(
		"get_account",
		{
			title: "Get account",
			description:
				"Returns the signed-in user's Indebtio account: name, home currency, country, timezone, how long closed debts are kept, and on how many devices push notifications are on. onboardingComplete is false until currency, country and timezone are set.",
			inputSchema: z.object({}),
			annotations: { readOnlyHint: true },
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
				country: z
					.string()
					.regex(/^[A-Za-z]{2}$/)
					.transform((code) => code.toUpperCase())
					.optional()
					.describe("ISO 3166-1 alpha-2 code, e.g. DK"),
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
			annotations: { readOnlyHint: false, idempotentHint: true },
		},
		async (input, context: ToolContext) => {
			requireWrite(context);
			if (input.retentionMonths) await setRetention(env.DB, userId(), input.retentionMonths);
			const user = await updateUser(env.DB, userId(), {
				display_name: input.displayName,
				home_currency: input.homeCurrency,
				country: input.country,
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
