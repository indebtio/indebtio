/**
 * The REST API's routes. Each one runs an MCP tool's own handler with the same
 * input schema, so the API and the assistant can't drift apart.
 */
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { registerTools } from "../mcp/server.ts";
import type { ToolContext } from "../mcp/context.ts";
import type { results } from "./schemas.ts";

export interface Tool {
	inputSchema: z.ZodObject;
	handler: (
		input: Record<string, unknown>,
		context: ToolContext,
	) => Promise<{ structuredContent: Record<string, unknown> }>;
}

let tools: Map<string, Tool> | undefined;

/** The MCP tools, by name: registered on a stand-in server that only collects them. */
export function allTools(): Map<string, Tool> {
	if (!tools) {
		const found = new Map<string, Tool>();
		const collector = {
			registerTool(id: string, config: { inputSchema: z.ZodObject }, handler: Tool["handler"]) {
				found.set(id, { inputSchema: config.inputSchema, handler });
			},
		};
		registerTools(collector as unknown as McpServer);
		tools = found;
	}
	return tools;
}

export function tool(name: string): Tool {
	const found = allTools().get(name);
	if (!found) throw new Error(`No tool called ${name}`);
	return found;
}

export interface Route {
	method: "get" | "post" | "patch" | "delete";
	/** Hono syntax. A parameter is passed to the tool under its own name. */
	path: string;
	tool: string;
	/** The name of the SDK method, and OpenAPI's operationId. */
	id: string;
	summary: string;
	result: keyof typeof results;
	/** Input the route itself decides. */
	fixed?: Record<string, unknown>;
	/** Input that only makes sense for an assistant. */
	hide?: string[];
	status?: 201;
}

/** With the debt in the path, there's no need to look it up by name. */
const BY_ID = ["person", "direction"];

export const ROUTES: Route[] = [
	{
		method: "get",
		path: "/account",
		tool: "get_account",
		id: "getAccount",
		summary: "Your account settings",
		result: "account",
	},
	{
		method: "patch",
		path: "/account",
		tool: "update_account",
		id: "updateAccount",
		summary: "Change your account settings",
		result: "account",
	},
	{
		method: "get",
		path: "/briefing",
		tool: "get_briefing",
		id: "getBriefing",
		summary: "What needs your attention, and totals",
		result: "briefing",
	},
	{
		method: "get",
		path: "/debts",
		tool: "list_debts",
		id: "listDebts",
		summary: "List debts (open ones by default)",
		result: "debts",
	},
	{
		method: "post",
		path: "/debts",
		tool: "create_debt",
		id: "createDebt",
		summary: "Record a debt. The link and code are only in this answer",
		result: "debtCreated",
		status: 201,
	},
	{
		method: "get",
		path: "/debts/:debtId",
		tool: "get_debt",
		id: "getDebt",
		summary: "One debt with its payments, messages and timeline",
		result: "debtDetail",
		hide: BY_ID,
	},
	{
		method: "patch",
		path: "/debts/:debtId",
		tool: "update_debt",
		id: "updateDebt",
		summary: "Change a debt, add to it or correct its total",
		result: "debt",
		hide: BY_ID,
	},
	{
		method: "delete",
		path: "/debts/:debtId",
		tool: "delete_debt",
		id: "deleteDebt",
		summary: "Delete a debt and everything about it, for good",
		result: "debtDeleted",
		fixed: { confirm: true },
		hide: BY_ID,
	},
	{
		method: "post",
		path: "/debts/:debtId/close",
		tool: "close_debt",
		id: "closeDebt",
		summary: "Close a debt as settled, forgiven or written off",
		result: "debt",
		hide: BY_ID,
	},
	{
		method: "post",
		path: "/debts/:debtId/access",
		tool: "regenerate_access",
		id: "regenerateAccess",
		summary: "Make a new link and code. The old link stops working",
		result: "share",
		hide: BY_ID,
	},
	{
		method: "post",
		path: "/debts/:debtId/replies",
		tool: "reply_to_debtor",
		id: "reply",
		summary: "Write on the debt page, answer a plan or end a dispute",
		result: "debt",
		hide: BY_ID,
	},
	{
		method: "post",
		path: "/debts/:debtId/payments",
		tool: "record_payment",
		id: "recordPayment",
		summary: "Record a payment. It counts at once",
		result: "payment",
		hide: BY_ID,
		status: 201,
	},
	{
		method: "post",
		path: "/bills",
		tool: "split_bill",
		id: "splitBill",
		summary: "Split a bill: one debt per person. The links and codes are only in this answer",
		result: "billSplit",
		status: 201,
	},
	{
		method: "get",
		path: "/people/:person",
		tool: "get_person",
		id: "getPerson",
		summary: "Every open debt with one person, and the net",
		result: "person",
	},
	{
		method: "post",
		path: "/people/:person/payments",
		tool: "spread_payment",
		id: "spreadPayment",
		summary: "Record one payment over several debts with the same person",
		result: "paymentSpread",
		status: 201,
	},
	{
		method: "post",
		path: "/payments/:paymentId/respond",
		tool: "respond_to_payment",
		id: "respondToPayment",
		summary: "Confirm or reject a payment the other person reported",
		result: "payment",
		hide: [...BY_ID, "debtId"],
	},
	{
		method: "post",
		path: "/payments/:paymentId/undo",
		tool: "undo_payment",
		id: "undoPayment",
		summary: "Take back a payment recorded by mistake",
		result: "payment",
		hide: [...BY_ID, "debtId"],
	},
	{
		method: "get",
		path: "/reminders",
		tool: "list_reminders",
		id: "listReminders",
		summary: "Scheduled reminders, and those due for you to send",
		result: "reminders",
	},
	{
		method: "post",
		path: "/debts/:debtId/reminders",
		tool: "schedule_reminder",
		id: "scheduleReminder",
		summary: "Schedule a reminder that you send yourself when it's due",
		result: "reminder",
		hide: ["person"],
		status: 201,
	},
	{
		method: "patch",
		path: "/reminders/:reminderId",
		tool: "update_reminder",
		id: "updateReminder",
		summary: "Change or cancel a reminder",
		result: "reminder",
		hide: ["person", "debtId"],
	},
	{
		method: "post",
		path: "/nudges/:nudgeId/sent",
		tool: "mark_reminder_sent",
		id: "markReminderSent",
		summary: "Say that you sent a due reminder",
		result: "nudge",
		hide: ["person", "debtId"],
	},
];

export const pathParams = (path: string) => [...path.matchAll(/:(\w+)/g)].map((m) => m[1]!);

/** What the caller sends in the body or query: the tool's input without what the route provides. */
export function callerSchema(route: Route): z.ZodObject {
	const provided = new Set([
		...pathParams(route.path),
		...(route.hide ?? []),
		...Object.keys(route.fixed ?? {}),
	]);
	const { shape } = tool(route.tool).inputSchema;
	return z.strictObject(
		Object.fromEntries(Object.entries(shape).filter(([key]) => !provided.has(key))),
	);
}
