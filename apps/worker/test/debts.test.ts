import { expect, it } from "vite-plus/test";
import { callTool, connect, toolError } from "./helpers.ts";

async function setUp(name: string, grant = ["read", "write"]) {
	const token = await connect(name, grant);
	await callTool(token, "update_account", {
		homeCurrency: "DKK",
		country: "DK",
		timezone: "Europe/Copenhagen",
	});
	return token;
}

it("records a debt owed to the user and returns a link and code to share", async () => {
	const token = await setUp("Maja");
	const created = await callTool(token, "create_debt", {
		direction: "owed_to_me",
		counterpartyName: "Lars",
		amount: "2000",
		lentOn: "2026-12-12",
		dueOn: "2027-01-31",
		note: "Concert tickets",
	});
	expect(created.debt).toMatchObject({
		counterpartyName: "Lars",
		amount: { amount: "2000.00", currency: "DKK" },
		balance: { amount: "2000.00", currency: "DKK" },
		status: "open",
		hasDebtPage: true,
	});
	expect(created.share.link).toMatch(/^http:\/\/localhost:5173\/d\/[A-Za-z0-9_-]{22}$/);
	expect(created.share.code).toMatch(/^\d{3} \d{3}$/);

	const listed = await callTool(token, "list_debts");
	expect(listed.debts).toHaveLength(1);
	expect(listed.debts[0].id).toBe(created.debt.id);
});

it("keeps the user's own debts private: no page, no code", async () => {
	const token = await setUp("Jonas");
	const created = await callTool(token, "create_debt", {
		direction: "owed_by_me",
		counterpartyName: "Mette",
		amount: 120,
		currency: "eur",
	});
	expect(created.share).toBeNull();
	expect(created.debt.hasDebtPage).toBe(false);
	expect(created.debt.amount).toEqual({ amount: "120.00", currency: "EUR" });
	expect(await toolError(token, "regenerate_access", { debtId: created.debt.id })).toContain(
		"Only money owed to you",
	);
});

it("adds and corrects amounts, records payments and settles when paid", async () => {
	const token = await setUp("Anna");
	const { debt } = await callTool(token, "create_debt", {
		direction: "owed_to_me",
		counterpartyName: "Søren",
		amount: "1000",
	});
	const added = await callTool(token, "update_debt", {
		debtId: debt.id,
		addAmount: { amount: "500", reason: "Dinner" },
	});
	expect(added.debt.amount.amount).toBe("1500.00");
	expect(
		await toolError(token, "update_debt", {
			debtId: debt.id,
			correctTotal: { amount: "1400", reason: " " },
		}),
	).toContain("reason");

	const paid = await callTool(token, "record_payment", {
		debtId: debt.id,
		amount: "600",
		note: "MobilePay",
	});
	expect(paid.debt.balance.amount).toBe("900.00");
	expect(await toolError(token, "record_payment", { debtId: debt.id, amount: "1000" })).toContain(
		"more than",
	);
	expect(
		await toolError(token, "record_payment", { debtId: debt.id, amount: "10", currency: "EUR" }),
	).toContain("DKK");

	const settled = await callTool(token, "record_payment", { debtId: debt.id, amount: "900" });
	expect(settled.debt).toMatchObject({ status: "settled", balance: { amount: "0.00" } });

	const detail = await callTool(token, "get_debt", { debtId: debt.id });
	expect(detail.timeline.map((e: { type: string }) => e.type)).toEqual([
		"created",
		"amount_added",
		"payment_recorded",
		"payment_recorded",
		"closed",
	]);
	expect(detail.payments).toHaveLength(2);
	expect((await callTool(token, "list_debts")).debts).toHaveLength(0);
	expect((await callTool(token, "list_debts", { status: "closed" })).debts).toHaveLength(1);
});

it("rejects bad amounts, dates and currencies with a clear message", async () => {
	const token = await setUp("Freja");
	const base = { direction: "owed_to_me", counterpartyName: "Ida" };
	expect(await toolError(token, "create_debt", { ...base, amount: "-5" })).toContain(
		"isn't an amount",
	);
	expect(await toolError(token, "create_debt", { ...base, amount: "10.555" })).toContain(
		"2 decimals",
	);
	expect(
		await toolError(token, "create_debt", { ...base, amount: "10", currency: "XYZ" }),
	).toContain("ISO 4217");
	expect(
		await toolError(token, "create_debt", { ...base, amount: "10", dueOn: "2026-02-30" }),
	).toContain("date");
	expect(
		await toolError(token, "create_debt", {
			...base,
			amount: "10",
			lentOn: "2026-05-01",
			dueOn: "2026-04-01",
		}),
	).toContain("before");
});

it("closes, briefs with totals per currency, and hides other users' debts", async () => {
	const token = await setUp("Emil");
	const other = await setUp("Nora");
	const { debt } = await callTool(token, "create_debt", {
		direction: "owed_to_me",
		counterpartyName: "A",
		amount: "300",
	});
	await callTool(token, "create_debt", {
		direction: "owed_by_me",
		counterpartyName: "B",
		amount: "100",
	});
	await callTool(token, "create_debt", {
		direction: "owed_to_me",
		counterpartyName: "C",
		amount: "50",
		currency: "EUR",
		dueOn: "2026-01-01",
		lentOn: "2025-12-01",
	});

	const briefing = await callTool(token, "get_briefing");
	expect(briefing.totals).toEqual(
		expect.arrayContaining([
			{ currency: "DKK", owedToMe: "300.00", owedByMe: "100.00", net: "200.00" },
			{ currency: "EUR", owedToMe: "50.00", owedByMe: "0.00", net: "50.00" },
		]),
	);
	expect(briefing.overdue.map((d: { counterpartyName: string }) => d.counterpartyName)).toEqual([
		"C",
	]);

	expect(await toolError(other, "get_debt", { debtId: debt.id })).toContain("doesn't exist");
	const closed = await callTool(token, "close_debt", {
		debtId: debt.id,
		outcome: "forgiven",
		reason: "Birthday",
	});
	expect(closed.debt).toMatchObject({ status: "forgiven", closeReason: "Birthday" });
	expect(await toolError(token, "record_payment", { debtId: debt.id, amount: "1" })).toContain(
		"already forgiven",
	);
});

it("lets a read-only connection list debts but not create them", async () => {
	const writer = await setUp("Olga");
	expect(writer).toBeTruthy();
	const reader = await connect("Viggo", ["read"]);
	expect((await callTool(reader, "list_debts")).debts).toEqual([]);
	expect(
		await toolError(reader, "create_debt", {
			direction: "owed_to_me",
			counterpartyName: "X",
			amount: "1",
		}),
	).toContain("read access");
});
