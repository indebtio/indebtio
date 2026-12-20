import { env } from "cloudflare:workers";
import { expect, it } from "vite-plus/test";
import {
	createDebt,
	closeDebt,
	getDebt,
	listDebts,
	listEvents,
	updateDebt,
} from "../src/core/debts.ts";
import {
	listPayments,
	recordPayment,
	reportPayment,
	respondToPayment,
} from "../src/core/payments.ts";
import { createUser, updateUser } from "../src/db/users.ts";

const links = { baseUrl: "http://localhost:5173", key: env.LINK_KEY };

/** A user with one open debt of 1,000 kr. */
async function setUp(direction: "owed_to_me" | "owed_by_me" = "owed_by_me") {
	const { id } = await createUser(env.DB, "Maja");
	const user = (await updateUser(env.DB, id, {
		home_currency: "DKK",
		timezone: "Europe/Copenhagen",
	}))!;
	const input = { direction, counterpartyName: "Lars", amount: "1000" };
	const { debt } = await createDebt(env.DB, user, input, links);
	return {
		user,
		debt,
		pay: (amount: string, requestId?: string) =>
			recordPayment(env.DB, user, debt.id, { amount, requestId }),
		add: (amount: string, requestId?: string) =>
			updateDebt(env.DB, user, debt.id, { addAmount: { amount }, requestId }),
		now: () => getDebt(env.DB, user.id, debt.id),
		events: async (type: string) =>
			(await listEvents(env.DB, debt.id)).filter((e) => e.type === type),
	};
}

/** Runs them at once; returns the error messages of those that failed. */
async function failures(calls: Promise<unknown>[]): Promise<string[]> {
	const results = await Promise.allSettled(calls);
	return results.flatMap((r) => {
		if (r.status === "fulfilled") return [];
		// Anything else would reach the person as a raw database error.
		expect((r.reason as Error).name, String(r.reason)).toBe("DomainError");
		return [(r.reason as Error).message];
	});
}

it("never takes more than the balance when payments arrive at once", async () => {
	const t = await setUp();
	const failed = await failures([t.pay("700"), t.pay("600")]);
	expect(failed).toHaveLength(1);
	expect(failed[0]).toContain("more than what's left to pay");
	expect([70000, 60000]).toContain((await t.now()).paid_minor);
	expect(await t.events("payment_recorded")).toHaveLength(1);
});

it("settles when payments that arrive at once cover the debt together", async () => {
	const t = await setUp();
	expect(await failures([t.pay("400"), t.pay("600")])).toEqual([]);
	expect(await t.now()).toMatchObject({ paid_minor: 100000, status: "settled" });
	expect(await t.events("closed")).toHaveLength(1);
});

it("keeps every addition when they arrive at once", async () => {
	const t = await setUp();
	expect(await failures([t.add("100"), t.add("200")])).toEqual([]);
	expect((await t.now()).amount_minor).toBe(130000);
});

it("doesn't let a correction wipe out an addition made at the same moment", async () => {
	const t = await setUp();
	const correct = updateDebt(env.DB, t.user, t.debt.id, {
		correctTotal: { amount: "900", reason: "Typo" },
	});
	const failed = await failures([t.add("100"), correct]);
	const { amount_minor } = await t.now();
	// Either the correction came first and the addition counts on top, or it's refused.
	expect(amount_minor).toBe(failed.length ? 110000 : 100000);
	expect(await t.events("amount_corrected")).toHaveLength(failed.length ? 0 : 1);
});

it("confirms a reported payment once, and never past the balance", async () => {
	const t = await setUp("owed_to_me");
	const reported = await reportPayment(env.DB, t.debt, { amount: "700" });
	const confirm = () => respondToPayment(env.DB, t.user.id, reported.id, "confirm");
	expect(await failures([confirm(), confirm()])).toHaveLength(1);
	expect(await t.events("payment_confirmed")).toHaveLength(1);

	const second = await reportPayment(env.DB, await t.now(), { amount: "200" });
	const confirmSecond = respondToPayment(env.DB, t.user.id, second.id, "confirm");
	expect(await failures([confirmSecond, t.pay("300")])).toHaveLength(1);
	expect((await t.now()).paid_minor).toBeLessThanOrEqual(100000);
});

it("doesn't change a debt that is being closed", async () => {
	const t = await setUp();
	const close = () => closeDebt(env.DB, t.user.id, t.debt.id, "forgiven");
	expect(await failures([close(), close(), t.add("50")])).not.toHaveLength(0);
	expect(await t.events("closed")).toHaveLength(1);
	expect((await t.now()).status).toBe("forgiven");
	expect(await failures([t.pay("10")])).toEqual(["This debt is already forgiven."]);
});

it("treats the same requestId at the same moment as one action", async () => {
	const t = await setUp();
	// Pays it in full, so the second call also finds the debt closed.
	const [a, b] = await Promise.all([t.pay("1000", "p"), t.pay("1000", "p")]);
	expect(a.payment.id).toBe(b.payment.id);
	expect([a, b].filter((r) => r.repeated)).toHaveLength(1);
	expect(b.debt.status).toBe("settled");
	expect(await listPayments(env.DB, t.debt.id)).toHaveLength(1);

	const input = {
		direction: "owed_by_me" as const,
		counterpartyName: "Mette",
		amount: "50",
		requestId: "d",
	};
	const [c, d] = await Promise.all([1, 2].map(() => createDebt(env.DB, t.user, input, links)));
	expect(c!.debt.id).toBe(d!.debt.id);

	const other = await setUp();
	await Promise.all([other.add("100", "x"), other.add("100", "x")]);
	await other.add("100", "x");
	expect((await other.now()).amount_minor).toBe(110000);
});

it("refuses a requestId reused for something else", async () => {
	const t = await setUp();
	await t.pay("400", "k");
	expect(await failures([t.pay("500", "k")])).toEqual([
		expect.stringContaining("already used for a payment of DKK 400.00"),
	]);
	await t.add("100", "k");
	expect(await failures([t.add("200", "k")])).toEqual([
		expect.stringContaining("already used for adding DKK 100.00"),
	]);
	expect(await t.now()).toMatchObject({ amount_minor: 110000, paid_minor: 40000 });

	const debt = { direction: "owed_by_me" as const, counterpartyName: "Mette", requestId: "d" };
	await createDebt(env.DB, t.user, { ...debt, amount: "50" }, links);
	expect(await failures([createDebt(env.DB, t.user, { ...debt, amount: "60" }, links)])).toEqual([
		expect.stringContaining("already used for a debt"),
	]);
});

it("counts identical payments that arrive at once only once, unless told otherwise", async () => {
	const t = await setUp();
	const failed = await failures([t.pay("100"), t.pay("100"), t.pay("100")]);
	expect(failed).toHaveLength(2);
	for (const message of failed) expect(message).toContain("looks like a repeat");
	expect((await t.now()).paid_minor).toBe(10000);
	expect(await t.events("payment_recorded")).toHaveLength(1);

	// Different requestIds don't make it a different payment, but the user's word does.
	expect(await failures([t.pay("100", "a"), t.pay("100", "b")])).toHaveLength(2);
	const again = { amount: "100", confirmDuplicate: true };
	await Promise.all([
		recordPayment(env.DB, t.user, t.debt.id, again),
		recordPayment(env.DB, t.user, t.debt.id, again),
	]);
	expect((await t.now()).paid_minor).toBe(30000);
});

it("gives every copy of one call the same payment", async () => {
	const t = await setUp();
	const results = await Promise.all([t.pay("100", "same"), t.pay("100", "same")]);
	expect(new Set(results.map((r) => r.payment.id)).size).toBe(1);
	expect((await t.now()).paid_minor).toBe(10000);
});

it("records identical debts that arrive at once only once, unless told otherwise", async () => {
	const { user } = await setUp();
	const create = (counterpartyName: string, more = {}) =>
		createDebt(
			env.DB,
			user,
			{ direction: "owed_to_me", counterpartyName, amount: "50", ...more },
			links,
		);
	const count = async (name: string) =>
		(await listDebts(env.DB, user.id, { counterpartyName: name })).length;

	const failed = await failures([create("Mette"), create("mette"), create("Mette")]);
	expect(failed).toHaveLength(2);
	for (const message of failed) expect(message).toContain("looks like a repeat");
	expect(await count("Mette")).toBe(1);

	// A split bill: the same amount from several people isn't a repeat.
	expect(await failures([create("Tom"), create("Sarah"), create("Emma")])).toEqual([]);

	// Different requestIds don't make it a different debt, but the user's word does.
	const ids = [create("James", { requestId: "a" }), create("James", { requestId: "b" })];
	expect(await failures(ids)).toHaveLength(1);
	const again = { confirmDuplicate: true };
	expect(await failures([create("James", again), create("James", again)])).toEqual([]);
	expect(await count("James")).toBe(3);
});
