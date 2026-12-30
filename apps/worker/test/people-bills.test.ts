/** Splitting a bill, where the user stands with one person, and one payment over several debts. */
import { env } from "cloudflare:workers";
import { expect, it } from "vite-plus/test";
import { shares } from "../src/core/bills.ts";
import { getDebt } from "../src/core/debts.ts";
import { reportPayment } from "../src/core/payments.ts";
import { callTool, connectSession, toolError } from "./helpers.ts";

async function setUp(name: string) {
	const session = await connectSession(name, ["read", "write"]);
	await callTool(session.token, "update_account", {
		homeCurrency: "EUR",
		timezone: "Europe/Dublin",
	});
	return session;
}
const owed = (counterpartyName: string, amount: string, extra: Record<string, unknown> = {}) => ({
	direction: "owed_to_me",
	counterpartyName,
	amount,
	...extra,
});
const countDebts = (userId: string) =>
	env.DB.prepare("SELECT COUNT(*) AS n FROM debts WHERE user_id = ?").bind(userId).first("n");
/** How many payments a user's debts have, and what they add up to. */
const paidSoFar = (userId: string) =>
	env.DB.prepare(
		`SELECT COUNT(*) AS n, SUM(p.converted_minor) AS minor FROM payments p
		 JOIN debts d ON d.id = p.debt_id WHERE d.user_id = ?`,
	)
		.bind(userId)
		.first();

it("shares a bill so that nothing is lost or made up", () => {
	expect(shares(12000, [null, null, null], true)).toEqual({
		people: [3000, 3000, 3000],
		user: 3000,
	});
	// The user takes the cent that doesn't divide.
	expect(shares(10000, [null, null], true)).toEqual({ people: [3333, 3333], user: 3334 });
	expect(shares(10000, [null, null, null], false)).toEqual({
		people: [3334, 3333, 3333],
		user: 0,
	});
	expect(shares(10000, [2500, null], true)).toEqual({ people: [2500, 3750], user: 3750 });
	expect(shares(10000, [6000, 3000], true)).toEqual({ people: [6000, 3000], user: 1000 });
	expect(shares(10000, [6000, 3000], false)).toBeNull();
	expect(shares(10000, [11000], true)).toBeNull();
	for (let total = 1; total < 300; total += 7) {
		for (const user of [true, false]) {
			const split = shares(total, [null, null, null, null], user)!;
			expect(split.people.reduce((a, b) => a + b, split.user)).toBe(total);
		}
	}
});

it("splits a bill into one private debt per person, all or nothing", async () => {
	const { token, userId } = await setUp("Emma");
	const bill = {
		total: "120",
		people: [{ name: "Tom" }, { name: "Grace" }, { name: "James" }],
		note: "Dinner",
		requestId: "bill-1",
	};
	const split = await callTool(token, "split_bill", bill);
	expect(split.userShare).toEqual({ amount: "30.00", currency: "EUR" });
	expect(split.debts.map((d: any) => [d.debt.counterpartyName, d.debt.balance.amount])).toEqual([
		["Tom", "30.00"],
		["Grace", "30.00"],
		["James", "30.00"],
	]);
	expect(new Set(split.debts.map((d: any) => d.share.link)).size).toBe(3);
	expect(split.nextSteps[0]).toContain("separate messages");

	const retry = await callTool(token, "split_bill", bill);
	expect(retry.debts.map((d: any) => d.debt.id)).toEqual(split.debts.map((d: any) => d.debt.id));
	expect(retry.debts[0].share).toBeNull();
	expect(await countDebts(userId)).toBe(3);

	// One of them looks like a repeat, so none is recorded.
	const again = { total: "60", people: [{ name: "Sarah" }, { name: "Tom", amount: "30" }] };
	expect(await toolError(token, "split_bill", again)).toContain("looks like a repeat");
	expect(await countDebts(userId)).toBe(3);

	const twice = { total: "60", people: [{ name: "Søren" }, { name: "soren" }] };
	expect(await toolError(token, "split_bill", twice)).toContain("on the list twice");
	const over = { total: "60", people: [{ name: "Sarah", amount: "70" }] };
	expect(await toolError(token, "split_bill", over)).toContain("don't add up");
	const zero = { total: "0.01", people: [{ name: "Sarah" }] };
	expect(await toolError(token, "split_bill", zero)).toContain("share would be nothing");
});

it("splits the largest bill within the free tier's 50 queries", async () => {
	const { token } = await setUp("Olivia");
	const people = Array.from({ length: 10 }, (_, i) => ({ name: `Person ${i}` }));
	const bill = { total: "110", people, requestId: "big" };
	expect((await callTool(token, "split_bill", bill)).debts).toHaveLength(10);
	expect((await callTool(token, "split_bill", bill)).debts).toHaveLength(10);
});

it("shows where the user stands with one person", async () => {
	const { token } = await setUp("Maja");
	await callTool(token, "create_debt", owed("Tom Walsh", "100"));
	await callTool(token, "create_debt", owed("Tom Walsh", "25", { currency: "GBP" }));
	await callTool(token, "create_debt", {
		direction: "owed_by_me",
		counterpartyName: "tom walsh",
		amount: "30",
	});
	const closed = await callTool(token, "create_debt", owed("Tom Walsh", "5"));
	await callTool(token, "close_debt", { debtId: closed.debt.id, outcome: "forgiven" });

	const tom = await callTool(token, "get_person", { person: "Tom" });
	expect(tom.debts).toHaveLength(3);
	expect(tom.closedDebts).toBe(1);
	expect(tom.totals).toContainEqual({
		currency: "EUR",
		owedToMe: "100.00",
		owedByMe: "30.00",
		net: "70.00",
	});
	expect(tom.nextSteps[0]).toContain("They owe each other");

	await callTool(token, "create_debt", owed("Tom Byrne", "7"));
	expect(await toolError(token, "get_person", { person: "Tom" })).toContain("Tom Byrne");
	expect(await toolError(token, "get_person", { person: "Tom Smith" })).toContain("no open debt");
});

it("spreads one payment over a person's debts, starting with the one due first", async () => {
	const { token, userId } = await setUp("Jack");
	const later = await callTool(token, "create_debt", owed("Tom", "50", { dueOn: "2099-02-01" }));
	const first = await callTool(token, "create_debt", owed("Tom", "60", { dueOn: "2099-01-01" }));
	const undated = await callTool(token, "create_debt", owed("Tom", "80"));
	await callTool(token, "create_debt", owed("Grace", "500"));

	const call = { person: "Tom", amount: "100", requestId: "spread-1", note: "Bank transfer" };
	const paid = await callTool(token, "spread_payment", call);
	expect(paid.amount).toEqual({ amount: "100.00", currency: "EUR" });
	expect(paid.payments.map((p: any) => [p.debtId, p.amount.amount])).toEqual([
		[first.debt.id, "60.00"],
		[later.debt.id, "40.00"],
	]);
	expect(paid.debts.map((d: any) => d.status)).toEqual(["settled", "open"]);
	expect(paid.nextSteps[0]).toContain("now settled");

	// A retry, and the same payment told twice, change nothing.
	const retry = await callTool(token, "spread_payment", call);
	expect(retry.payments.map((p: any) => p.id)).toEqual(paid.payments.map((p: any) => p.id));
	const { requestId: _, ...told } = call;
	expect(await toolError(token, "spread_payment", told)).toContain("looks like a repeat");
	expect(await paidSoFar(userId)).toEqual({ n: 2, minor: 10000 });

	expect(await toolError(token, "spread_payment", { person: "Tom", amount: "90.01" })).toContain(
		"EUR 90.00",
	);
	const debt = await getDebt(env.DB, userId, undated.debt.id);
	await reportPayment(env.DB, debt, { amount: "20" });
	expect(await toolError(token, "spread_payment", { person: "Tom", amount: "15" })).toContain(
		"already reported a payment",
	);
	const undone = await callTool(token, "undo_payment", {
		paymentId: paid.payments[0].id,
		reason: "Entered twice",
	});
	expect(undone.debt.status).toBe("open");
});

it("asks who paid, and in which currency, when it isn't clear", async () => {
	const { token } = await setUp("Freja");
	await callTool(token, "create_debt", owed("Tom", "50"));
	await callTool(token, "create_debt", owed("Tom", "50", { currency: "GBP" }));
	await callTool(token, "create_debt", {
		direction: "owed_by_me",
		counterpartyName: "Tom",
		amount: "20",
	});
	const pay = { person: "Tom", amount: "10" };
	expect(await toolError(token, "spread_payment", pay)).toContain("owe each other");
	expect(await toolError(token, "spread_payment", { ...pay, direction: "owed_to_me" })).toContain(
		"EUR and GBP",
	);
	const mine = await callTool(token, "spread_payment", { ...pay, direction: "owed_by_me" });
	expect(mine.debts[0].balance.amount).toBe("10.00");
	const sek = { ...pay, direction: "owed_to_me", currency: "SEK" };
	expect(await toolError(token, "spread_payment", sek)).toContain("use record_payment");
});

it("records a spread payment once when two calls arrive together", async () => {
	const { token, userId } = await setUp("Sarah");
	for (const amount of ["10", "20", "30"]) {
		await callTool(token, "create_debt", owed("Tom", amount));
	}
	const call = { person: "Tom", amount: "25", requestId: "same" };
	const [a, b] = await Promise.all([
		callTool(token, "spread_payment", call),
		callTool(token, "spread_payment", call),
	]);
	expect(a.payments.map((p: any) => p.id)).toEqual(b.payments.map((p: any) => p.id));
	expect(await paidSoFar(userId)).toEqual({ n: 2, minor: 2500 });
});
