/** MCP tools for reminders: schedule, list, change or cancel, and mark sent. */
import type { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { getDebt, listDebts } from "../core/debts.ts";
import { DomainError } from "../core/errors.ts";
import { findDebt } from "../core/lookup.ts";
import { countSubscriptions } from "../core/push.ts";
import {
	activeReminder,
	CAP_DAYS,
	dueNudges,
	getReminder,
	markNudgeSent,
	reminderView,
	scheduleReminder,
	updateReminder,
	type ReminderRow,
} from "../core/reminders.ts";
import { currentUser, LANGUAGE, links, requireWrite, result, type ToolContext } from "./context.ts";
import { afterSchedule } from "./next-steps.ts";

const debtRef = {
	debtId: z.string().min(1).optional().describe("The debt's id, if you have it"),
	person: z
		.string()
		.max(60)
		.optional()
		.describe("Instead of debtId: the other person's name as the user says it"),
};

const repeat = z
	.discriminatedUnion("every", [
		z.object({ every: z.literal("week") }),
		z.object({
			every: z.literal("month"),
			count: z.number().int().min(1).max(12).optional().describe("Every N months; default 1"),
		}),
		z.object({
			every: z.literal("days"),
			count: z.number().int().min(CAP_DAYS).max(365).describe(`Every N days, at least ${CAP_DAYS}`),
		}),
		z.object({
			every: z
				.literal("installment")
				.describe(
					"Follows the accepted payment plan: goes off for each installment that isn't paid yet",
				),
			daysBefore: z
				.number()
				.int()
				.min(0)
				.max(6)
				.optional()
				.describe("How many days before each due date; default 0, on the day itself"),
		}),
	])
	.describe("How often it repeats until the debt is paid. Leave it out for a one-off.");

const time = z
	.string()
	.optional()
	.describe("Time of day in the user's timezone, HH:MM between 08:00 and 21:00. Default 09:00.");

const MESSAGE = `The message the user will send, drafted by you and approved by them. For money owed to the user, put {link} where the debt page link goes; it's filled in when the reminder comes due. If it follows a payment plan, {amount} becomes what's left of that installment. Kind, short and factual, no threats or pressure. ${LANGUAGE.drafting}`;

export function registerReminderTools(server: McpServer): void {
	const db = () => env.DB;

	async function reminderFor(
		userId: string,
		ref: { reminderId?: string; debtId?: string; person?: string },
	) {
		if (ref.reminderId) return getReminder(db(), userId, ref.reminderId);
		const debt = await findDebt(db(), userId, ref);
		const reminder = await activeReminder(db(), debt.id);
		if (!reminder)
			throw new DomainError(`There's no active reminder for ${debt.counterparty_name}.`);
		return reminder;
	}

	async function view(reminder: ReminderRow, userId: string, timeZone: string | null) {
		return reminderView(reminder, await getDebt(db(), userId, reminder.debt_id), timeZone);
	}

	server.registerTool(
		"schedule_reminder",
		{
			title: "Schedule a reminder",
			description: `Schedules a reminder on a debt: once, repeating until it's paid, or with each installment of an accepted payment plan (repeat every: installment, without on). When it comes due, Indebtio tells the user (push notification and get_briefing) with the message ready to send from their own chat app; it never contacts the other person. For money the user owes, it's a reminder for the user themselves. Rules the server enforces: one active reminder per debt, at most one every ${CAP_DAYS} days, only between 08:00 and 21:00, paused while disputed. Always show the user the exact message before scheduling.`,
			inputSchema: z.object({
				...debtRef,
				message: z.string().min(1).max(1000).describe(MESSAGE),
				on: z
					.string()
					.optional()
					.describe(
						'The first date, YYYY-MM-DD. Work it out from "now" in any result. Needed unless the reminder follows the payment plan.',
					),
				time,
				repeat: repeat.optional(),
				stopAfter: z
					.number()
					.int()
					.min(1)
					.max(100)
					.optional()
					.describe("Stop after this many reminders. Leave out to continue until paid."),
			}),
			annotations: { readOnlyHint: false },
		},
		async ({ debtId, person, ...input }, context: ToolContext) => {
			requireWrite(context);
			const user = await currentUser();
			const debt = await findDebt(db(), user.id, { debtId, person });
			const reminder = await scheduleReminder(db(), user, debt, input);
			const shown = reminderView(reminder, debt, user.timezone);
			return result(
				{
					reminder: shown,
					nextSteps: afterSchedule(shown, await countSubscriptions(db(), user.id)),
				},
				user,
			);
		},
	);

	server.registerTool(
		"list_reminders",
		{
			title: "List reminders",
			description:
				"Active and paused reminders with their next date, and reminders that are due and waiting for the user to send (with the message, link filled in).",
			inputSchema: z.object({}),
			annotations: { readOnlyHint: true },
		},
		async () => {
			const user = await currentUser();
			const { results } = await db()
				.prepare("SELECT * FROM reminders WHERE user_id = ? AND status = 'active' ORDER BY next_at")
				.bind(user.id)
				.all<ReminderRow>();
			const debts = new Map(
				(await listDebts(db(), user.id, { status: "all" })).map((d) => [d.id, d]),
			);
			return result(
				{
					reminders: results
						.filter((r) => debts.has(r.debt_id))
						.map((r) => reminderView(r, debts.get(r.debt_id)!, user.timezone)),
					due: await dueNudges(db(), links(), user.id),
				},
				user,
			);
		},
	);

	server.registerTool(
		"update_reminder",
		{
			title: "Change or cancel a reminder",
			description: `Changes a reminder's message, next date, time, repeat or stop rule, or cancels it. Find it by reminderId, or by the debt (debtId or person). A new date, time or repeat restarts the schedule from that date, within the same rules (at most one every ${CAP_DAYS} days, 08:00 to 21:00). ${LANGUAGE.drafting}`,
			inputSchema: z.object({
				reminderId: z.string().min(1).optional(),
				...debtRef,
				message: z.string().min(1).max(1000).optional().describe(MESSAGE),
				on: z.string().optional().describe("The next date, YYYY-MM-DD"),
				time,
				repeat: repeat.nullable().optional().describe("New repeat, or null to make it a one-off"),
				stopAfter: z.number().int().min(1).max(100).nullable().optional(),
				cancel: z.boolean().optional().describe("Cancel the reminder"),
			}),
			annotations: { readOnlyHint: false },
		},
		async ({ reminderId, debtId, person, ...input }, context: ToolContext) => {
			requireWrite(context);
			const user = await currentUser();
			const reminder = await reminderFor(user.id, { reminderId, debtId, person });
			const updated = await updateReminder(db(), user, reminder, input);
			return result({ reminder: await view(updated, user.id, user.timezone) }, user);
		},
	);

	server.registerTool(
		"mark_reminder_sent",
		{
			title: "Mark a reminder sent",
			description:
				"Records that the user sent a due reminder's message themselves. Give its nudgeId (from get_briefing or list_reminders), or the debt (debtId or person) for its latest due reminder. Only after the user says they sent it.",
			inputSchema: z.object({
				nudgeId: z.string().min(1).optional(),
				...debtRef,
			}),
			annotations: { readOnlyHint: false, idempotentHint: true },
		},
		async ({ nudgeId, ...ref }, context: ToolContext) => {
			requireWrite(context);
			const user = await currentUser();
			const debtId = nudgeId ? undefined : (await findDebt(db(), user.id, ref)).id;
			const nudge = await markNudgeSent(db(), user.id, { nudgeId, debtId });
			return result({ nudgeId: nudge.id, status: nudge.status, sentAt: nudge.sent_at }, user);
		},
	);
}
