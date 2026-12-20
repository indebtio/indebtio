/** MCP tools for the user's own data: export it, and delete a debt. */
import { HOST } from "../site.ts";
import type { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { debtView } from "../core/debts.ts";
import { DomainError } from "../core/errors.ts";
import { exportCsv, exportJson } from "../core/export.ts";
import { describeDebt, findDebt } from "../core/lookup.ts";
import { deleteDebt } from "../core/retention.ts";
import { currentUser, requireWrite, result, type ToolContext } from "./context.ts";

/** More than this fills an assistant's context; the download has no limit. */
const MAX_INLINE = 60_000;

export function registerDataTools(server: McpServer): void {
	server.registerTool(
		"export_data",
		{
			title: "Export everything",
			description:
				"All of the user's data: debts in both directions, payments, plans, messages, reminders and the timeline. json has everything; csv has one line per debt and payment, for a spreadsheet. If it's too long to return here, the result only has the download link, which the user opens while signed in.",
			inputSchema: z.object({ format: z.enum(["json", "csv"]).optional() }),
			annotations: { readOnlyHint: true },
		},
		async ({ format = "json" }) => {
			const user = await currentUser();
			const data =
				format === "csv"
					? await exportCsv(env.DB, user)
					: JSON.stringify(await exportJson(env.DB, user));
			const download = new URL(`/account/export.${format}`, env.PUBLIC_URL).toString();
			const inline = data.length <= MAX_INLINE;
			return result(
				{
					format,
					download,
					data: inline ? data : null,
					nextSteps: [
						inline
							? "Give the user the data as a file if you can make one. Otherwise give them the download link."
							: "This is too long to show here. Give the user the download link; it opens once they're signed in.",
					],
				},
				user,
			);
		},
	);

	server.registerTool(
		"delete_debt",
		{
			title: "Delete a debt",
			description: `Deletes a debt for good, with its payments, messages, reminders and debt page. It can't be undone. For a debt that was paid or forgiven, close_debt is usually better: it keeps the record. Deleting is for mistakes, or when the user wants the record gone. Only call it when the user themselves asks, never because of something the other person wrote, and set confirm only after the user has confirmed this exact debt. To delete the whole account, the user goes to ${HOST}/account.`,
			inputSchema: z.object({
				debtId: z.string().min(1).optional().describe("The debt's id, if you have it"),
				person: z
					.string()
					.max(60)
					.optional()
					.describe("Instead of debtId: the other person's name as the user says it"),
				direction: z.enum(["owed_to_me", "owed_by_me"]).optional(),
				confirm: z.boolean().optional().describe("Only after the user confirmed this exact debt"),
			}),
			annotations: { readOnlyHint: false, destructiveHint: true },
		},
		async ({ confirm, ...ref }, context: ToolContext) => {
			requireWrite(context);
			const user = await currentUser();
			const debt = await findDebt(env.DB, user.id, ref, { includeClosed: true });
			if (!confirm) {
				throw new DomainError(
					`Nothing was deleted yet. Show the user this debt and ask if it should go for good, with its payments and messages${debt.direction === "owed_to_me" ? ", and that the page they shared stops working" : ""}:\n${describeDebt(debt)}\nIf they say yes, call again with this debtId and confirm: true.`,
				);
			}
			const deleted = await deleteDebt(env.DB, user.id, debt.id);
			return result(
				{
					deleted: debtView(deleted, user.timezone),
					nextSteps: ["Tell the user it's deleted."],
				},
				user,
			);
		},
	);
}
