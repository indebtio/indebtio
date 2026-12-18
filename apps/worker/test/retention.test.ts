import { env } from "cloudflare:workers";
import { expect, it } from "vite-plus/test";
import { closeDebt, createDebt } from "../src/core/debts.ts";
import { listDeletingSoon, runRetention, setRetention } from "../src/core/retention.ts";
import { reportAbuse } from "../src/core/thread.ts";
import { createUser, updateUser } from "../src/db/users.ts";
import { Browser, callTool, connectSession, toolError } from "./helpers.ts";

const links = { baseUrl: "http://localhost:5173", key: env.LINK_KEY };
const day = (iso: string) => new Date(`${iso}T12:00:00Z`);

async function closedDebt() {
	const { id } = await createUser(env.DB, "Maja");
	const user = (await updateUser(env.DB, id, { home_currency: "EUR", timezone: "UTC" }))!;
	const input = { direction: "owed_to_me" as const, counterpartyName: "Tom", amount: "20" };
	const { debt } = await createDebt(env.DB, user, input, links);
	await closeDebt(env.DB, user.id, debt.id, "forgiven");
	await env.DB.prepare("UPDATE debts SET closed_at = '2020-01-01T00:00:00.000Z' WHERE id = ?")
		.bind(debt.id)
		.run();
	const exists = async () =>
		Boolean(await env.DB.prepare("SELECT 1 FROM debts WHERE id = ?").bind(debt.id).first());
	const noticed = async (now: Date) =>
		(await runRetention(env.DB, now)).notices.some((n) => n.userId === user.id);
	return { user, debt, exists, noticed };
}

it("gives 30 days' notice, then deletes a closed debt and everything about it", async () => {
	const t = await closedDebt();
	expect(await t.noticed(day("2020-11-30"))).toBe(false);
	expect(await t.noticed(day("2020-12-05"))).toBe(true);
	expect(await listDeletingSoon(env.DB, t.user.id)).toMatchObject([
		{ counterpartyName: "Tom", deletesOn: "2021-01-04" },
	]);
	// Told once, and kept until the notice is 30 days old even though a year has passed.
	expect(await t.noticed(day("2021-01-02"))).toBe(false);
	expect(await t.exists()).toBe(true);
	await runRetention(env.DB, day("2021-01-05"));
	expect(await t.exists()).toBe(false);
	const events = env.DB.prepare("SELECT 1 FROM debt_events WHERE debt_id = ?").bind(t.debt.id);
	expect(await events.first()).toBeNull();
});

it("never deletes without notice, even when the job has been down", async () => {
	const t = await closedDebt();
	expect(await t.noticed(day("2024-01-01"))).toBe(true);
	expect(await t.exists()).toBe(true);
	await runRetention(env.DB, day("2024-01-20"));
	expect(await t.exists()).toBe(true);
});

it("starts over when the period changes, and waits for an abuse report to be reviewed", async () => {
	const t = await closedDebt();
	expect(await t.noticed(day("2020-12-10"))).toBe(true);
	await setRetention(env.DB, t.user.id, 36);
	expect(await listDeletingSoon(env.DB, t.user.id)).toEqual([]);
	await runRetention(env.DB, day("2021-06-01"));
	expect(await t.exists()).toBe(true);

	await reportAbuse(env.DB, { ...t.debt, paid_minor: 0 }, "Rude");
	await t.noticed(day("2023-01-01"));
	await runRetention(env.DB, day("2023-03-01"));
	expect(await t.exists()).toBe(true);
	await env.DB.prepare("UPDATE debts SET abuse_reviewed_at = 'x' WHERE id = ?")
		.bind(t.debt.id)
		.run();
	await runRetention(env.DB, day("2023-03-01"));
	expect(await t.exists()).toBe(false);
});

it("exports everything, deletes one debt after a confirmation, and then the account", async () => {
	const { token, browser, userId } = await connectSession("Maja", ["read", "write"]);
	await callTool(token, "update_account", {
		homeCurrency: "EUR",
		country: "IE",
		timezone: "Europe/Dublin",
		retentionMonths: 36,
	});
	const created = await callTool(token, "create_debt", {
		direction: "owed_to_me",
		counterpartyName: "Tom",
		amount: "200",
		note: '=HYPERLINK("http://evil.example"), "tickets"',
	});
	await callTool(token, "record_payment", { person: "Tom", amount: "50" });
	await callTool(token, "create_debt", {
		direction: "owed_by_me",
		counterpartyName: "Emma",
		amount: "10",
	});

	const exported = await callTool(token, "export_data");
	const data = JSON.parse(exported.data);
	expect(data.account.retentionMonths).toBe(36);
	expect(data.debts).toHaveLength(2);
	expect(data.debts[0].payments).toHaveLength(1);
	expect(data.debts[0].timeline.map((e: { type: string }) => e.type)).toEqual([
		"created",
		"payment_recorded",
	]);
	const csv = await browser.fetch("/account/export.csv");
	expect(csv.headers.get("Content-Disposition")).toContain("indebtio.csv");
	const text = await csv.text();
	expect(text.trim().split("\r\n")).toHaveLength(4);
	// A note can't become a formula in a spreadsheet.
	expect(text).toContain(`"'=HYPERLINK(""http://evil.example""), ""tickets"""`);
	expect((await new Browser().fetch("/account/export.json")).status).toBe(302);

	expect(await toolError(token, "delete_debt", { person: "Emma" })).toContain(
		"Nothing was deleted yet",
	);
	await callTool(token, "delete_debt", { person: "Emma", confirm: true });
	expect((await callTool(token, "list_debts", { status: "all" })).debts).toHaveLength(1);

	const page = new URL(created.share.link).pathname;
	const remove = (body: Record<string, string>) =>
		browser.fetch("/account/delete", { method: "POST", body: new URLSearchParams(body) });
	expect((await remove({})).headers.get("Location")).toBe("/account");
	expect((await new Browser().fetch(page)).status).toBe(200);
	expect(await (await remove({ confirm: "yes" })).text()).toContain("Your account is deleted");
	expect((await new Browser().fetch(page)).status).toBe(404);
	expect((await browser.fetch("/account")).status).toBe(302);
	for (const table of ["debts", "credentials"]) {
		const left = env.DB.prepare(`SELECT 1 FROM ${table} WHERE user_id = ?`).bind(userId);
		expect(await left.first(), table).toBeNull();
	}
	await expect(callTool(token, "get_account")).rejects.toThrow();
});
