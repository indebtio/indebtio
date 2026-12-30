import { env, exports } from "cloudflare:workers";
import { expect, it } from "vite-plus/test";
import { allTools, ROUTES } from "../src/api/routes.ts";
import { results } from "../src/api/schemas.ts";
import { createApiKey } from "../src/db/api-keys.ts";
import { createUser, updateUser } from "../src/db/users.ts";
import { addInterval, today } from "../src/core/dates.ts";
import { Browser, callTool, connectSession } from "./helpers.ts";

const BASE = "http://localhost:5173/api/v1";

async function call(key: string | null, method: string, path: string, body?: unknown) {
	const response = await exports.default.fetch(
		new Request(BASE + path, {
			method,
			headers: key ? { Authorization: `Bearer ${key}` } : {},
			body: body === undefined ? undefined : JSON.stringify(body),
		}),
	);
	return { status: response.status, body: (await response.json()) as any };
}

async function account(canWrite = true) {
	const { id } = await createUser(env.DB, "Maja");
	await updateUser(env.DB, id, { home_currency: "EUR", timezone: "Europe/Dublin" });
	return { id, key: await createApiKey(env.DB, id, { name: "Script", canWrite }) };
}

it("covers every tool except the export, which has its own route", () => {
	const covered = [...ROUTES.map((r) => r.tool), "export_data"];
	expect(covered.sort()).toEqual([...allTools().keys()].sort());
	expect(new Set(ROUTES.map((r) => r.id)).size).toBe(ROUTES.length);
});

it("runs a debt from start to finish, with answers that match the OpenAPI schemas", async () => {
	const { key, id: userId } = await account();
	const seen = new Set<string>();
	/** Calls a route by its id, and checks the answer against its schema, allowing nothing extra. */
	const run = async (id: string, params: Record<string, string> = {}, body?: unknown) => {
		const route = ROUTES.find((r) => r.id === id)!;
		const path = route.path.replaceAll(/:(\w+)/g, (_, name: string) => params[name]!);
		const answer = await call(key, route.method.toUpperCase(), path, body);
		expect(answer.status, JSON.stringify(answer.body)).toBe(route.status ?? 200);
		const parsed = results[route.result].parse(answer.body);
		expect(parsed, id).toEqual(answer.body);
		seen.add(id);
		return answer.body;
	};

	await run("getAccount");
	await run("updateAccount", {}, { displayName: "Maja B" });
	const created = await run(
		"createDebt",
		{},
		{
			direction: "owed_to_me",
			counterpartyName: "Tom",
			amount: "200",
			lentOn: addInterval(today(), "month", -35),
		},
	);
	const debtId = created.debt.id as string;
	expect(created.share.link).toContain("/d/");
	await run("updateDebt", { debtId }, { note: "Concert tickets" });
	await run("listDebts");
	const paid = await run("recordPayment", { debtId }, { amount: 50 });
	expect(paid.debt.balance.amount).toBe("150.00");
	await run("undoPayment", { paymentId: paid.payment.id }, { reason: "Entered twice" });
	await env.DB.prepare(
		`INSERT INTO payments (id, debt_id, reported_by, amount_minor, currency, converted_minor, paid_on, status)
		 VALUES ('api-pending', ?, 'debtor', 1000, 'EUR', 1000, ?, 'pending')`,
	)
		.bind(debtId, today())
		.run();
	const reminder = await run(
		"scheduleReminder",
		{ debtId },
		{
			message: "Hi Tom, a friendly reminder: {link}",
			on: addInterval(today(), "day", 2),
		},
	);
	await env.DB.prepare(
		"INSERT INTO nudges (id, reminder_id, debt_id, due_at, status) VALUES ('api-nudge', ?, ?, '2026-01-01T00:00:00.000Z', 'due')",
	)
		.bind(reminder.reminder.reminderId, debtId)
		.run();
	await run("listReminders");
	const briefing = await run("getBriefing");
	expect(briefing.paymentsToConfirm).toHaveLength(1);
	// Polling the API doesn't use up the assistant's news.
	const user = env.DB.prepare("SELECT briefing_seen_at AS at FROM users WHERE id = ?").bind(userId);
	expect(await user.first("at")).toBeNull();
	await run("respondToPayment", { paymentId: "api-pending" }, { decision: "confirm" });
	await run("markReminderSent", { nudgeId: "api-nudge" });
	await run("updateReminder", { reminderId: reminder.reminder.reminderId }, { cancel: true });
	await run("reply", { debtId }, { message: "Thanks!" });
	await run("regenerateAccess", { debtId });
	await run("getDebt", { debtId });
	await run("splitBill", {}, { total: "30", people: [{ name: "Tom" }, { name: "Grace" }] });
	expect((await run("getPerson", { person: "Tom" })).debts).toHaveLength(2);
	const spread = await run("spreadPayment", { person: "Tom" }, { amount: "15" });
	expect(spread.payments).toHaveLength(1);
	await run("closeDebt", { debtId }, { outcome: "forgiven" });
	expect((await call(key, "GET", "/export")).body.debts).toHaveLength(3);
	await run("deleteDebt", { debtId });
	expect((await call(key, "GET", `/debts/${debtId}`)).status).toBe(404);
	expect([...seen].sort()).toEqual(ROUTES.map((r) => r.id).sort());
});

it("refuses wrong keys, read-only keys, other people's debts and bad input", async () => {
	expect((await call(null, "GET", "/account")).status).toBe(401);
	expect((await call(`indebtio_${"a".repeat(43)}`, "GET", "/account")).status).toBe(401);

	const owner = await account();
	const debt = { direction: "owed_by_me", counterpartyName: "Tom", amount: "10" };
	const { id } = (await call(owner.key, "POST", "/debts", debt)).body.debt;
	const other = await account(false);
	expect((await call(other.key, "GET", `/debts/${id}`)).status).toBe(404);
	const refused = await call(other.key, "POST", "/debts", debt);
	expect([refused.status, refused.body.error.code]).toEqual([403, "read_only_key"]);

	const unknown = await call(owner.key, "POST", "/debts", { ...debt, amuont: "10" });
	expect([unknown.status, unknown.body.error.code]).toEqual([400, "invalid_request"]);
	const tooMuch = await call(owner.key, "POST", `/debts/${id}/payments`, { amount: "11" });
	expect([tooMuch.status, tooMuch.body.error.code]).toEqual([422, "not_possible"]);
	// The path decides which debt, not the body.
	const sneaky = await call(other.key, "GET", `/debts/${id}?debtId=x`);
	expect(sneaky.status).toBe(400);
});

it("limits each key to 60 requests a minute", async () => {
	const { key } = await account();
	let allowed = 0;
	// The count starts over on the minute, so a run that crosses one gets up to 60 more.
	while (allowed <= 120 && (await call(key, "GET", "/account")).status === 200) allowed++;
	expect(allowed).toBeGreaterThanOrEqual(60);
	expect(allowed).toBeLessThanOrEqual(120);
});

it("describes itself with OpenAPI, without a key", async () => {
	const { status, body } = await call(null, "GET", "/openapi.json");
	expect(status).toBe(200);
	expect(body.paths["/debts/{debtId}"].get.operationId).toBe("getDebt");
	const create = body.paths["/debts"].post.requestBody.content["application/json"].schema;
	expect(create.required).toEqual(["direction", "counterpartyName", "amount"]);
	const pay = body.paths["/debts/{debtId}/payments"].post;
	expect(pay.requestBody.content["application/json"].schema.properties).not.toHaveProperty(
		"person",
	);
});

it("makes a key on the account page, shows it once and deletes it", async () => {
	const { browser, token } = await connectSession("Maja", ["read"]);
	const post = (fields: Record<string, string>) => ({
		method: "POST",
		body: new URLSearchParams(fields),
	});
	const made = await (
		await browser.fetch("/account/keys", post({ name: "<b>Backup</b>", write: "yes" }))
	).text();
	const key = /indebtio_[\w-]{43}/.exec(made)![0];
	expect((await call(key, "GET", "/account")).status).toBe(200);
	const page = await (await browser.fetch("/account")).text();
	expect(page).toContain("&lt;b&gt;Backup&lt;/b&gt;");
	expect(page).not.toContain(key);
	const id = /name="id" value="([^"]+)"/.exec(page)![1]!;

	const stranger = await connectSession("Tom", ["read"]);
	await stranger.browser.fetch("/account/keys/remove", post({ id }));
	expect((await call(key, "GET", "/account")).status).toBe(200);
	await browser.fetch("/account/keys/remove", post({ id }));
	expect((await call(key, "GET", "/account")).status).toBe(401);
	// An assistant's token is for /mcp only, and an API key doesn't sign anyone in.
	expect((await call(token, "GET", "/account")).status).toBe(401);
	expect((await new Browser().fetch("/account/keys", post({ name: "x" }))).status).toBe(303);
	await callTool(token, "get_account");
});
