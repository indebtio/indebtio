import { env } from "cloudflare:workers";
import { expect, it } from "vite-plus/test";
import { closeDebt, createDebt, getDebt, listEvents } from "../src/core/debts.ts";
import {
	recordPayment,
	reportPayment,
	respondToPayment,
	undoPayment,
} from "../src/core/payments.ts";
import { dispute } from "../src/core/thread.ts";
import { createUser, updateUser } from "../src/db/users.ts";
import { Browser, callTool, connect, toolError } from "./helpers.ts";

const links = { baseUrl: "http://localhost:5173", key: env.LINK_KEY };

/** A user who is owed 1,000 kr. by Lars. */
async function setUp() {
	const { id } = await createUser(env.DB, "Maja");
	const user = (await updateUser(env.DB, id, {
		home_currency: "DKK",
		country: "DK",
		timezone: "Europe/Copenhagen",
	}))!;
	const { debt } = await createDebt(
		env.DB,
		user,
		{ direction: "owed_to_me", counterpartyName: "Lars", amount: "1000" },
		links,
	);
	return {
		user,
		debt,
		pay: (amount: string, requestId?: string) =>
			recordPayment(env.DB, user, debt.id, { amount, requestId }),
		undo: (paymentId: string, reason = "Entered twice") =>
			undoPayment(env.DB, user.id, paymentId, reason),
		now: () => getDebt(env.DB, user.id, debt.id),
		events: async () => (await listEvents(env.DB, debt.id)).map((e) => e.type),
	};
}

it("stops counting an undone payment, which can then be recorded again", async () => {
	const t = await setUp();
	const { payment } = await t.pay("400", "a");
	const undone = await t.undo(payment.id);
	expect(undone.reopened).toBe(false);
	expect(undone.debt).toMatchObject({ paid_minor: 0, status: "open" });
	expect(await t.events()).toEqual(["created", "payment_recorded", "payment_undone"]);

	await expect(t.undo(payment.id)).rejects.toThrow("already undone");
	// A late retry of the first call must not look as if the payment still counts.
	await expect(t.pay("400", "a")).rejects.toThrow("was undone");
	// Recording it again isn't mistaken for a repeat.
	expect((await t.pay("400", "b")).debt.paid_minor).toBe(40000);
});

it("reopens a debt the payment had settled", async () => {
	const t = await setUp();
	await t.pay("300");
	const { payment, debt } = await t.pay("700");
	expect(debt.status).toBe("settled");
	const undone = await t.undo(payment.id);
	expect(undone.reopened).toBe(true);
	expect(undone.debt).toMatchObject({
		status: "open",
		paid_minor: 30000,
		closed_at: null,
		close_reason: null,
	});
	expect((await t.events()).slice(-2)).toEqual(["payment_undone", "reopened"]);
	expect((await t.pay("700", "again")).debt.status).toBe("settled");
});

it("carries on a dispute that was open when the debt was settled", async () => {
	const t = await setUp();
	await dispute(env.DB, t.debt, "I already paid half");
	const { payment } = await t.pay("1000");
	expect((await t.undo(payment.id)).debt.status).toBe("disputed");
});

it("leaves debts the user closed alone", async () => {
	for (const outcome of ["settled", "forgiven", "written_off"] as const) {
		const t = await setUp();
		const { payment } = await t.pay("400");
		await closeDebt(env.DB, t.user.id, t.debt.id, outcome);
		await expect(t.undo(payment.id)).rejects.toThrow("closed as");
		expect(await t.now()).toMatchObject({ status: outcome, paid_minor: 40000 });
	}
});

it("only undoes confirmed payments, with a reason, for the debt's owner", async () => {
	const t = await setUp();
	const reported = await reportPayment(env.DB, t.debt, { amount: "100" });
	await expect(t.undo(reported.id)).rejects.toThrow("isn't confirmed yet");
	await respondToPayment(env.DB, t.user.id, reported.id, "confirm");
	await expect(t.undo(reported.id, "  ")).rejects.toThrow("needs a reason");
	const other = await setUp();
	await expect(other.undo(reported.id)).rejects.toThrow();
	expect((await t.now()).paid_minor).toBe(10000);
	expect((await t.undo(reported.id)).debt.paid_minor).toBe(0);

	const second = await reportPayment(env.DB, t.debt, { amount: "200" });
	await respondToPayment(env.DB, t.user.id, second.id, "reject");
	await expect(t.undo(second.id)).rejects.toThrow("was rejected");
});

it("undoes a payment once when requests arrive together", async () => {
	const t = await setUp();
	const { payment: first } = await t.pay("400");
	const { payment: second } = await t.pay("600");
	const results = await Promise.allSettled([t.undo(first.id), t.undo(first.id), t.undo(second.id)]);
	const failed = results.filter((r) => r.status === "rejected");
	expect(failed).toHaveLength(1);
	expect((failed[0]!.reason as Error).message).toContain("already undone");
	expect(await t.now()).toMatchObject({ status: "open", paid_minor: 0 });
	const events = await t.events();
	expect(events.filter((e) => e === "payment_undone")).toHaveLength(2);
	expect(events.filter((e) => e === "reopened")).toHaveLength(1);
});

it("never undoes a payment on a debt closed at the same moment", async () => {
	const t = await setUp();
	const { payment } = await t.pay("400");
	const results = await Promise.allSettled([
		closeDebt(env.DB, t.user.id, t.debt.id, "forgiven"),
		t.undo(payment.id),
	]);
	for (const r of results) {
		if (r.status === "rejected") expect((r.reason as Error).name).toBe("DomainError");
	}
	const undone = results[1]!.status === "fulfilled";
	expect(await t.now()).toMatchObject({ status: "forgiven", paid_minor: undone ? 0 : 40000 });
});

it("works by name through the assistant and shows on the debt page", async () => {
	const token = await connect("Maja", ["read", "write"]);
	await callTool(token, "update_account", {
		homeCurrency: "EUR",
		country: "IE",
		timezone: "Europe/Dublin",
	});
	const created = await callTool(token, "create_debt", {
		direction: "owed_to_me",
		counterpartyName: "Tom",
		amount: "200",
	});
	expect(await toolError(token, "undo_payment", { person: "Tom", reason: "Typo" })).toContain(
		"no payment to undo",
	);
	await callTool(token, "record_payment", { person: "Tom", amount: "50" });
	await callTool(token, "record_payment", { person: "Tom", amount: "150" });
	// The debt is settled by now; the name still finds it.
	const choices = await toolError(token, "undo_payment", { person: "Tom", reason: "Typo" });
	expect(choices).toContain("2 payments");
	const paymentId = /150\.00.*paymentId ([^)]+)\)/.exec(choices)![1];
	const undone = await callTool(token, "undo_payment", { paymentId, reason: "Wrong person" });
	expect(undone.payment.status).toBe("undone");
	expect(undone.debt).toMatchObject({ status: "open", balance: { amount: "150.00" } });
	expect(undone.nextSteps[0]).toContain("open again");
	// One payment is left, so the name is enough.
	const last = await callTool(token, "undo_payment", { person: "Tom", reason: "Typo" });
	expect(last.debt.balance.amount).toBe("200.00");

	const page = await (await new Browser().fetch(new URL(created.share.link).pathname)).text();
	expect(page).toMatch(/Payment of EUR\s150\.00 taken back: Wrong person/);
	expect(page).toContain("Open again");
});
