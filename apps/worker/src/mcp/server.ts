import { McpServer } from "@modelcontextprotocol/server";
import { getMcpAuthContext } from "agents/mcp/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { getUser, updateUser, type User } from "../db/users.ts";

export type AuthProps = { userId: string };

const INSTRUCTIONS = `Indebtio keeps track of money people owe the user (and money the user owes others), and helps them send kind, respectful reminders. It never collects debts or takes legal action.

When a user connects for the first time, call get_account. If home currency, country or timezone are missing, ask the user and save them with update_account before anything else.`;

function userId(): string {
	const props = getMcpAuthContext()?.props as AuthProps | undefined;
	if (!props?.userId) throw new Error("Not signed in");
	return props.userId;
}

type ToolContext = { http?: { authInfo?: { scopes?: string[] } } };

/** Tools that change data need the "write" scope; the user may have granted only "read". */
function requireWrite(context: ToolContext): void {
	if (!context.http?.authInfo?.scopes?.includes("write")) {
		throw new Error(
			'This assistant was only given read access. Reconnect Indebtio and allow "Create and change" to make changes.',
		);
	}
}

function accountView(user: User) {
	return {
		displayName: user.display_name,
		homeCurrency: user.home_currency,
		country: user.country,
		timezone: user.timezone,
		locale: user.locale,
		retentionMonths: user.retention_months,
		createdAt: user.created_at,
		onboardingComplete: Boolean(user.home_currency && user.country && user.timezone),
	};
}

function result(data: unknown) {
	return {
		content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }],
		structuredContent: data as Record<string, unknown>,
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

	server.registerTool(
		"get_account",
		{
			title: "Get account",
			description:
				"Returns the signed-in user's Indebtio account: name, home currency, country, timezone, language and how long closed debts are kept. onboardingComplete is false until currency, country and timezone are set.",
			inputSchema: z.object({}),
			annotations: { readOnlyHint: true },
		},
		async () => {
			const user = await getUser(env.DB, userId());
			if (!user) throw new Error("Account not found");
			return result(accountView(user));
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
					.describe("ISO 4217 code, e.g. DKK, EUR, USD"),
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
				locale: z
					.string()
					.min(2)
					.max(35)
					.optional()
					.describe("BCP 47 language tag, e.g. da-DK or en"),
				retentionMonths: z
					.union([z.literal(3), z.literal(12), z.literal(36)])
					.optional()
					.describe("Months to keep closed debts before automatic deletion"),
			}),
			annotations: { readOnlyHint: false, idempotentHint: true },
		},
		async (input, context: ToolContext) => {
			requireWrite(context);
			const user = await updateUser(env.DB, userId(), {
				display_name: input.displayName,
				home_currency: input.homeCurrency,
				country: input.country,
				timezone: input.timezone,
				locale: input.locale,
				retention_months: input.retentionMonths,
			});
			if (!user) throw new Error("Account not found");
			return result(accountView(user));
		},
	);

	return server;
}
