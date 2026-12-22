import { env } from "cloudflare:workers";
import { expect, it } from "vite-plus/test";
import { listReportedAccounts } from "../src/core/abuse.ts";
import { getBriefing } from "../src/core/briefing.ts";
import { addInterval, today } from "../src/core/dates.ts";
import { closeDebt, createDebt, updateDebt } from "../src/core/debts.ts";
import { recordPayment, reportPayment } from "../src/core/payments.ts";
import { runDueReminders, scheduleReminder } from "../src/core/reminders.ts";
import { debtorMessage, reportAbuse } from "../src/core/thread.ts";
import { createUser, getUser, updateUser } from "../src/db/users.ts";
import { forBriefing } from "../src/mcp/next-steps.ts";

const links = { baseUrl: "http://localhost:5173", key: env.LINK_KEY };

async function setUp(count = 1) {
	const { id } = await createUser(env.DB, "Maja");
	const user = (await updateUser(env.DB, id, { home_currency: "EUR", timezone: "UTC" }))!;
	const debts = [];
	for (let i = 0; i < count; i++) {
		const input = {
			direction: "owed_to_me" as const,
			counterpartyName: `Person ${i}`,
			amount: "100",
		};
		debts.push(await createDebt(env.DB, user, input, links));
	}
	return { user, debts };
}

/** The database, counting queries as Cloudflare's limit of 50 a request does: a batch is one. */
function countingDb() {
	const count = { queries: 0 };
	const statement = (inner: D1PreparedStatement): D1PreparedStatement =>
		new Proxy(inner, {
			get(target, key) {
				const value = Reflect.get(target, key) as unknown;
				if (typeof value !== "function") return value;
				return (...args: unknown[]) => {
					if (key === "bind") return statement(target.bind(...args));
					count.queries++;
					return Reflect.apply(value, target, args) as unknown;
				};
			},
		});
	const db = {
		prepare: (sql: string) => statement(env.DB.prepare(sql)),
		batch: (statements: D1PreparedStatement[]) => {
			count.queries++;
			return env.DB.batch(statements);
		},
	} as D1Database;
	return { db, count };
}

it("fills in every due reminder without a query for each", async () => {
	const { user, debts } = await setUp(20);
	for (const { debt } of debts) {
		await scheduleReminder(env.DB, user, debt, {
			message: "Hi, see {link}",
			on: addInterval(today(), "day", 1),
		});
	}
	await runDueReminders(env.DB, new Date(Date.now() + 3 * 86_400_000));
	const { db, count } = countingDb();
	const { briefing } = await getBriefing(db, user, links);
	expect(new Set(briefing.remindersDue.map((n) => n.text))).toEqual(
		new Set(debts.map((d) => `Hi, see ${d.access!.url}`)),
	);
	expect(briefing.remindersDue.some((n) => n.linkMissing)).toBe(false);
	expect(count.queries).toBeLessThan(15);
});

it("lists many abuse reports without a query for each", async () => {
	const { debts, user } = await setUp(30);
	for (const { debt } of debts) await reportAbuse(env.DB, debt, `About ${debt.counterparty_name}`);
	const { db, count } = countingDb();
	const account = (await listReportedAccounts(db)).find((a) => a.userId === user.id)!;
	expect(account.waiting).toBe(30);
	expect(account.debts).toHaveLength(20);
	const names = new Map(debts.map((d) => [d.debt.id, d.debt.counterparty_name]));
	for (const debt of account.debts) {
		expect(debt.reports.map((r) => r.reason)).toEqual([`About ${names.get(debt.debtId)}`]);
	}
	expect(count.queries).toBe(3);
});

it("leaves messages that don't fit for the next briefing", async () => {
	const { user, debts } = await setUp();
	for (let i = 0; i < 60; i++) await debtorMessage(env.DB, debts[0]!.debt, `Message ${i}`);
	const first = await getBriefing(env.DB, user, links);
	expect(first.briefing.newMessages).toHaveLength(50);
	expect(forBriefing(first).join()).toContain("The next get_briefing has the rest");
	const second = await getBriefing(env.DB, (await getUser(env.DB, user.id))!, links);
	expect(second.more).toBe(false);
	const seen = [first, second].flatMap((b) => b.briefing.newMessages.map((m) => m.text));
	expect(new Set(seen).size).toBe(60);
	const third = await getBriefing(env.DB, (await getUser(env.DB, user.id))!, links);
	expect(third.briefing.newMessages).toHaveLength(0);
});

it("stops asking about a reported payment once the debt is closed", async () => {
	const { user, debts } = await setUp();
	const { debt } = debts[0]!;
	await reportPayment(env.DB, debt, { amount: "100" });
	expect((await getBriefing(env.DB, user, links)).briefing.paymentsToConfirm).toHaveLength(1);
	await closeDebt(env.DB, user.id, debt.id, "settled");
	expect((await getBriefing(env.DB, user, links)).briefing.paymentsToConfirm).toHaveLength(0);
});

it("settles a debt whose total is corrected to what's been paid", async () => {
	const { user, debts } = await setUp();
	const { debt } = debts[0]!;
	await recordPayment(env.DB, user, debt.id, { amount: "40" });
	const lower = { correctTotal: { amount: "50", reason: "Typo" } };
	expect((await updateDebt(env.DB, user, debt.id, lower)).status).toBe("open");
	const paid = { correctTotal: { amount: "40", reason: "Typo" } };
	expect((await updateDebt(env.DB, user, debt.id, paid)).status).toBe("settled");
});
