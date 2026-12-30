/**
 * MCP tools for debts, payments, the briefing and the thread. Thin wrappers over
 * src/core: they check scope, parse input and shape the result, including
 * nextSteps for the assistant.
 */
import type { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { getBriefing } from "../core/briefing.ts";
import { MAX_PEOPLE, splitBill } from "../core/bills.ts";
import { homeConverter } from "../core/home.ts";
import {
	balanceMinor,
	closeDebt,
	createDebt,
	debtView,
	listDebts,
	regenerateAccess,
	updateDebt,
} from "../core/debts.ts";
import { debtDetail } from "../core/detail.ts";
import { DomainError, RateLimitError } from "../core/errors.ts";
import { describeDebt, findDebt, type DebtRef } from "../core/lookup.ts";
import { moneyView } from "../core/money.ts";
import {
	listPayments,
	paymentView,
	recordPayment,
	respondToPayment,
	undoPayment,
} from "../core/payments.ts";
import { getPerson, spreadPayment } from "../core/people.ts";
import { followNewPlan } from "../core/reminders.ts";
import { replyToDebtor } from "../core/thread.ts";
import {
	ADDS,
	CHANGES,
	READS,
	currentUser,
	isApiCall,
	LANGUAGE,
	links,
	requireWrite,
	result,
	type ToolContext,
} from "./context.ts";
import { SHOWS_CARD } from "./card.ts";
import * as next from "./next-steps.ts";

/** Amounts are decimal strings; numbers are accepted too, since assistants often send them. */
const amount = z
	.union([z.string(), z.number()])
	.transform((value) => String(value))
	.describe('Decimal amount in the debt\'s currency, e.g. "200" or "200.50"');
const date = (what: string) =>
	z.string().describe(`${what}, as YYYY-MM-DD. Work it out from "now" in any result.`);
const currency = z.string().length(3).describe("ISO 4217 code, e.g. EUR, USD, GBP");
const direction = z.enum(["owed_to_me", "owed_by_me"]);

/** Which debt: its id, or the other person's name. */
const debtRef = {
	debtId: z.string().min(1).optional().describe("The debt's id, if you have it"),
	person: z
		.string()
		.max(60)
		.optional()
		.describe(
			"Instead of debtId: the other person's name as the user says it, e.g. Tom. If several debts match, the error lists them.",
		),
	direction: direction
		.optional()
		.describe("With person: narrows the search when the user both owes and is owed by them"),
};
const requestId = z
	.string()
	.max(100)
	.optional()
	.describe(
		"A unique string you make up for this action. Reuse it if you retry the same call, so nothing is recorded twice.",
	);
const confirmDuplicate = z
	.boolean()
	.optional()
	.describe(
		"Only after the user confirms it's really a second one, when a tool warned of a repeat",
	);

const SHARE_NOTE =
	"The link and code are shown only now. The code lets the other person answer on the page; it can go in the same message or separately. If they're lost, use regenerate_access.";

/** The most debts in one list_debts result. */
const PAGE = 200;

const person = z
	.string()
	.min(1)
	.max(60)
	.describe("The other person's name as the user says it, e.g. Tom");

async function limitNewDebts(userId: string): Promise<void> {
	const { success } = await env.DEBT_RATE_LIMIT.limit({ key: userId });
	if (!success) {
		throw new RateLimitError(
			"That's a lot of new debts in a short time, so this one wasn't recorded. Wait a minute, then call again with the same requestId.",
		);
	}
}

export function registerDebtTools(server: McpServer): void {
	const db = () => env.DB;
	const find = async (userId: string, ref: DebtRef, includeClosed = false) =>
		findDebt(db(), userId, ref, { includeClosed });

	server.registerTool(
		"create_debt",
		{
			title: "Record a debt",
			description: `Records money lent or borrowed. direction "owed_to_me" means the other person owes the user: it gets a calm web page the user can share, and the result includes its link and a 6-digit code. "owed_by_me" means the user owes them: Indebtio just keeps track, and nothing is shared. Currency defaults to the user's home currency, the lent date to today. More money lent to someone who already owes the user usually belongs on the existing debt (update_debt, addAmount): ask if unsure. Indebtio never contacts anyone: the user sends the link and code from their own chat app. ${SHARE_NOTE}`,
			inputSchema: z.object({
				direction,
				counterpartyName: z
					.string()
					.min(1)
					.max(60)
					.describe(
						"The other person's name as the user calls them, e.g. Tom. Nothing else about them is stored.",
					),
				amount,
				currency: currency.optional(),
				lentOn: date("When the money was lent").optional(),
				dueOn: date("When it should be paid back").optional(),
				note: z
					.string()
					.max(280)
					.optional()
					.describe(
						"What it was for, e.g. Concert tickets. Shown on the debt page, so keep it neutral and in the language the other person reads (the user's, unless told otherwise).",
					),
				requestId,
				confirmDuplicate,
			}),
			annotations: ADDS,
			_meta: SHOWS_CARD,
		},
		async (input, context: ToolContext) => {
			await requireWrite(context);
			const user = await currentUser();
			await limitNewDebts(user.id);
			const { debt, access, repeated } = await createDebt(db(), user, input, links());
			return result(
				{
					debt: debtView(debt, user.timezone),
					share: access ? { link: access.url, code: access.code, note: SHARE_NOTE } : null,
					nextSteps: next.afterCreate(debt, Boolean(access), repeated),
				},
				user,
			);
		},
	);

	server.registerTool(
		"list_debts",
		{
			title: "List debts",
			description: `Lists the user's debts with what's been paid and the balance (homeBalance is an estimate in the user's home currency, when it differs). Defaults to open debts in both directions. Filter by status, direction, the other person's name or currency. Returns up to ${PAGE} at a time: total says how many match, and offset continues from there.`,
			inputSchema: z.object({
				status: z.enum(["open", "closed", "all"]).optional(),
				direction: direction.optional(),
				counterpartyName: z.string().max(60).optional().describe("Matches part of the name"),
				currency: currency.optional(),
				// A number in a tool call, text in the REST API's query.
				offset: z.coerce.number().int().min(0).optional().describe("How many to skip; default 0"),
			}),
			annotations: READS,
		},
		async ({ offset = 0, ...filter }) => {
			const user = await currentUser();
			const all = await listDebts(db(), user.id, filter);
			const debts = all.slice(offset, offset + PAGE);
			const home = await homeConverter(db(), user, debts);
			return result(
				{
					debts: debts.map((d) => ({
						...debtView(d, user.timezone),
						homeBalance: home.view(balanceMinor(d), d.currency),
					})),
					total: all.length,
					homeRatesFrom: home.ratesFrom,
				},
				user,
			);
		},
	);

	server.registerTool(
		"get_debt",
		{
			title: "Get a debt",
			description: `One debt with its payments, payment plan (and each installment's status), the message thread with the other person, the full timeline, and nextSteps for anything waiting on the user. Finds closed debts too. ${LANGUAGE.relaying}`,
			inputSchema: z.object(debtRef),
			annotations: READS,
		},
		async (ref) => {
			const user = await currentUser();
			const debt = await find(user.id, ref, true);
			const detail = await debtDetail(db(), user.id, debt.id, user.timezone);
			return result({ ...detail, nextSteps: next.forDebt(detail) }, user);
		},
	);

	server.registerTool(
		"update_debt",
		{
			title: "Update a debt",
			description: `Changes a debt's name, note or due date. More money lent on the same debt goes in addAmount (it's shown as a dated addition), with a requestId. A mistake in the total goes in correctTotal with a reason, which the other person sees; if that's what has already been paid, the debt is settled. Every change is kept in the timeline. Notes and reasons appear on the debt page: ${LANGUAGE.drafting}`,
			inputSchema: z.object({
				...debtRef,
				rename: z.string().min(1).max(60).optional().describe("A new name for the other person"),
				note: z.string().max(280).optional(),
				dueOn: date("New due date")
					.nullable()
					.optional()
					.describe("New due date (YYYY-MM-DD), or null to remove it"),
				addAmount: z
					.object({
						amount,
						on: date("When it was lent").optional(),
						reason: z.string().max(280).optional(),
					})
					.optional(),
				correctTotal: z
					.object({
						amount: amount.describe("The corrected total"),
						reason: z.string().min(1).max(280),
					})
					.optional(),
				requestId,
			}),
			annotations: CHANGES,
		},
		async ({ debtId, person, direction, rename, ...input }, context: ToolContext) => {
			await requireWrite(context);
			const user = await currentUser();
			const debt = await find(user.id, { debtId, person, direction });
			const updated = await updateDebt(db(), user, debt.id, {
				...input,
				counterpartyName: rename,
			});
			const nextSteps = updated.status === "settled" ? next.afterPayment(updated, false) : [];
			return result({ debt: debtView(updated, user.timezone), nextSteps }, user);
		},
	);

	server.registerTool(
		"close_debt",
		{
			title: "Close a debt",
			description:
				"Closes a debt as settled (paid some other way), forgiven or written off, with an optional reason. Debts paid in full through recorded payments close themselves. Ask the user before closing.",
			inputSchema: z.object({
				...debtRef,
				outcome: z.enum(["settled", "forgiven", "written_off"]),
				reason: z.string().max(280).optional(),
			}),
			annotations: CHANGES,
		},
		async ({ outcome, reason, ...ref }, context: ToolContext) => {
			await requireWrite(context);
			const user = await currentUser();
			const debt = await find(user.id, ref);
			const closed = await closeDebt(db(), user.id, debt.id, outcome, reason);
			return result(
				{ debt: debtView(closed, user.timezone), nextSteps: next.afterClose(closed) },
				user,
			);
		},
	);

	server.registerTool(
		"regenerate_access",
		{
			title: "New link and code",
			description: `Makes a new link and access code for a debt page, for when the old ones were lost or reached the wrong person. The old link stops working at once. ${SHARE_NOTE}`,
			inputSchema: z.object(debtRef),
			annotations: CHANGES,
		},
		async (ref, context: ToolContext) => {
			await requireWrite(context);
			const user = await currentUser();
			const debt = await find(user.id, ref);
			const access = await regenerateAccess(db(), user.id, debt.id, links());
			return result(
				{
					share: { link: access.url, code: access.code, note: SHARE_NOTE },
					nextSteps: next.afterAccess(debt),
				},
				user,
			);
		},
	);

	server.registerTool(
		"record_payment",
		{
			title: "Record a payment",
			description:
				"Records a payment the user reports, in either direction (they were paid, or they paid). It counts at once. It can be in another currency: it then counts at the European Central Bank's rate for the day it was paid (the result's countsAs), unless the user says what they agreed it counts for. When the balance reaches zero, the debt is marked settled. If the other person already reported this payment on the debt page, confirm it with respond_to_payment instead. A payment recorded by mistake can be taken back with undo_payment.",
			inputSchema: z.object({
				...debtRef,
				amount,
				currency: currency.optional().describe("Defaults to the debt's currency"),
				countsAs: amount
					.optional()
					.describe(
						"Only for a payment in another currency: what it counts for in the debt's currency, if the user says they agreed on an amount. Otherwise leave it out.",
					),
				paidOn: date("When it was paid").optional(),
				note: z.string().max(280).optional().describe("e.g. bank transfer, cash"),
				requestId,
				confirmDuplicate,
			}),
			annotations: ADDS,
		},
		async ({ debtId, person, direction, ...input }, context: ToolContext) => {
			await requireWrite(context);
			const user = await currentUser();
			const found = await find(user.id, { debtId, person, direction });
			const { payment, debt, repeated } = await recordPayment(db(), user, found.id, input);
			return result(
				{
					payment: paymentView(payment, debt.currency),
					debt: debtView(debt, user.timezone),
					nextSteps: next.afterPayment(debt, repeated),
				},
				user,
			);
		},
	);

	server.registerTool(
		"split_bill",
		{
			title: "Split a bill",
			description: `Splits a bill the user paid, such as a dinner or a trip, between the user and other people: each other person gets a debt of their own, with its own page, link and code. Shares are equal unless a person has an amount. The user takes the cents that don't divide. All the debts are recorded, or none.`,
			inputSchema: z.object({
				total: amount.describe('The whole bill, e.g. "120"'),
				currency: currency.optional(),
				people: z
					.array(
						z.object({
							name: z.string().min(1).max(60).describe("The other person's name"),
							amount: amount
								.optional()
								.describe("What this person owes, if it isn't an equal share"),
						}),
					)
					.min(1)
					.max(MAX_PEOPLE)
					.describe("Everyone who owes the user a share, without the user"),
				includeUser: z
					.boolean()
					.optional()
					.describe("Whether the user also has a share of the bill. Default true."),
				lentOn: date("When the user paid the bill").optional(),
				dueOn: date("When it should be paid back").optional(),
				note: z
					.string()
					.max(280)
					.optional()
					.describe("What it was for, e.g. Dinner on Friday. Everyone sees it on their page."),
				requestId,
				confirmDuplicate,
			}),
			annotations: ADDS,
			_meta: SHOWS_CARD,
		},
		async (input, context: ToolContext) => {
			await requireWrite(context, input.people.length);
			const user = await currentUser();
			await limitNewDebts(user.id);
			const { created, currency, totalMinor, userMinor } = await splitBill(
				db(),
				user,
				input,
				links(),
			);
			return result(
				{
					total: moneyView(totalMinor, currency),
					userShare: moneyView(userMinor, currency),
					debts: created.map(({ debt, access }) => ({
						debt: debtView(debt, user.timezone),
						share: access ? { link: access.url, code: access.code, note: SHARE_NOTE } : null,
					})),
					nextSteps: next.afterSplit(created),
				},
				user,
			);
		},
	);

	server.registerTool(
		"get_person",
		{
			title: "Get a person",
			description:
				"How the user stands with one person: every open debt between them in both directions, what each owes the other per currency, the net, and an estimate in the home currency when there are other currencies. For questions like how things stand with Tom.",
			inputSchema: z.object({ person }),
			annotations: READS,
			_meta: SHOWS_CARD,
		},
		async (input) => {
			const user = await currentUser();
			const found = await getPerson(db(), user, input.person);
			return result({ ...found, nextSteps: next.forPerson(found) }, user);
		},
	);

	server.registerTool(
		"spread_payment",
		{
			title: "Spread a payment",
			description:
				"Records one payment that covers several debts with the same person, in either direction. It pays off the debts in the payment's currency one after another, the one due first before the others, and counts at once. For a payment on a single debt, or in another currency than the debt, there's record_payment. Each part can be taken back with undo_payment.",
			inputSchema: z.object({
				person,
				direction: direction
					.optional()
					.describe(
						"Who paid, needed only when both owe each other: owed_to_me if they paid the user, owed_by_me if the user paid them",
					),
				amount,
				currency: currency
					.optional()
					.describe("Needed only when the debts are in several currencies"),
				paidOn: date("When it was paid").optional(),
				note: z.string().max(280).optional().describe("e.g. bank transfer, cash"),
				requestId,
				confirmDuplicate,
			}),
			annotations: ADDS,
		},
		async (input, context: ToolContext) => {
			await requireWrite(context);
			const user = await currentUser();
			const { repeated, ...paid } = await spreadPayment(db(), user, input);
			return result({ ...paid, nextSteps: next.afterSpread(paid, repeated) }, user);
		},
	);

	server.registerTool(
		"respond_to_payment",
		{
			title: "Confirm or reject a payment",
			description: `Confirms or rejects a payment the other person reported on the debt page (see get_briefing, paymentsToConfirm). Give its paymentId, or person if that debt has just one payment waiting. Only confirm money the user actually received. A rejection reason is shown to the other person: ${LANGUAGE.drafting}`,
			inputSchema: z.object({
				paymentId: z.string().min(1).optional(),
				...debtRef,
				decision: z.enum(["confirm", "reject"]),
				reason: z.string().max(280).optional(),
			}),
			annotations: CHANGES,
		},
		async ({ paymentId, decision, reason, ...ref }, context: ToolContext) => {
			await requireWrite(context);
			const user = await currentUser();
			let id = paymentId;
			if (!id) {
				const debt = await find(user.id, ref);
				const pending = (await listPayments(db(), debt.id)).filter((p) => p.status === "pending");
				if (pending.length !== 1) {
					throw new DomainError(
						pending.length
							? `${debt.counterparty_name} has ${pending.length} payments waiting:\n${pending.map((p) => `- ${paymentView(p).amount.amount} ${p.currency}, paid ${p.paid_on} (paymentId ${p.id})`).join("\n")}\nAsk the user which one, then call again with its paymentId.`
							: `${debt.counterparty_name} has no reported payment waiting for confirmation.\n${describeDebt(debt)}`,
					);
				}
				id = pending[0]!.id;
			}
			const { payment, debt } = await respondToPayment(db(), user.id, id, decision, reason);
			return result(
				{
					payment: paymentView(payment, debt.currency),
					debt: debtView(debt, user.timezone),
					nextSteps: next.afterResponse(debt, payment),
				},
				user,
			);
		},
	);

	server.registerTool(
		"undo_payment",
		{
			title: "Undo a payment",
			description: `Takes back a payment that was recorded or confirmed by mistake: it stops counting, and a debt it had settled opens again. Give its paymentId, or person if that debt has just one payment that counts. To fix a wrong amount or date, undo it and record the right one. Ask the user before undoing. It stays in the timeline, and the reason is shown to the other person: ${LANGUAGE.drafting}`,
			inputSchema: z.object({
				paymentId: z.string().min(1).optional(),
				...debtRef,
				reason: z.string().min(1).max(280).describe("Why, in neutral words, e.g. Entered twice"),
			}),
			annotations: CHANGES,
		},
		async ({ paymentId, reason, ...ref }, context: ToolContext) => {
			await requireWrite(context);
			const user = await currentUser();
			let id = paymentId;
			if (!id) {
				const debt = await find(user.id, ref, true);
				const counted = (await listPayments(db(), debt.id)).filter((p) => p.status === "confirmed");
				if (counted.length !== 1) {
					throw new DomainError(
						counted.length
							? `This debt has ${counted.length} payments:\n${counted.map((p) => `- ${paymentView(p).amount.amount} ${p.currency}, paid ${p.paid_on}${p.note ? `, "${p.note}"` : ""} (paymentId ${p.id})`).join("\n")}\nAsk the user which one, then call again with its paymentId.`
							: `This debt has no payment to undo.\n${describeDebt(debt)}\nIf the user means another debt, it may be closed: look with list_debts (status: all).`,
					);
				}
				id = counted[0]!.id;
			}
			const { payment, debt, reopened } = await undoPayment(db(), user.id, id, reason);
			return result(
				{
					payment: paymentView(payment, debt.currency),
					debt: debtView(debt, user.timezone),
					nextSteps: next.afterUndo(debt, reopened),
				},
				user,
			);
		},
	);

	server.registerTool(
		"get_briefing",
		{
			title: "What's new",
			description: `What needs the user's attention: reminders due to send, what the other people did since the last briefing (acknowledgments, reported payments, proposed plans, disputes, messages), payments to confirm, plans to answer, disputed and overdue debts, debts due this week, totals per currency and an estimate in the home currency, and nextSteps in order of importance. Call it when the user asks what's new or how things stand. ${LANGUAGE.relaying}`,
			inputSchema: z.object({}),
			annotations: READS,
			_meta: SHOWS_CARD,
		},
		async () => {
			const user = await currentUser();
			const found = await getBriefing(db(), user, links(), { markSeen: !isApiCall() });
			return result({ ...found.briefing, nextSteps: next.forBriefing(found) }, user);
		},
	);

	server.registerTool(
		"reply_to_debtor",
		{
			title: "Reply on a debt",
			description: `Answers the other person on a debt's page: a message, accepting or declining their proposed payment plan, and/or ending a dispute once you've agreed. ${LANGUAGE.drafting} Indebtio doesn't notify the other person; the result's nextSteps say how to let them know.`,
			inputSchema: z.object({
				...debtRef,
				message: z.string().max(1000).optional(),
				plan: z.enum(["accept", "decline"]).optional(),
				planId: z
					.string()
					.optional()
					.describe("Needed with plan: the id of the proposed plan the user saw"),
				resolveDispute: z.boolean().optional(),
				confirmDuplicate,
			}),
			annotations: CHANGES,
		},
		async ({ debtId, person, direction, ...input }, context: ToolContext) => {
			await requireWrite(context);
			const user = await currentUser();
			const found = await find(user.id, { debtId, person, direction: direction ?? "owed_to_me" });
			const debt = await replyToDebtor(db(), user.id, found.id, input);
			const nextSteps = next.afterReply(debt);
			if (input.plan === "accept") {
				const reminder = await followNewPlan(db(), user, debt);
				nextSteps.push(next.afterPlan(debt, reminder));
			}
			return result({ debt: debtView(debt, user.timezone), nextSteps }, user);
		},
	);
}
