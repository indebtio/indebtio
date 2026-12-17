/** What makes the tools easy for an assistant to use correctly: dates, names, repeats, next steps. */
import { expect, it } from "vite-plus/test";
import { callTool, connect, toolError } from "./helpers.ts";

async function setUp(name: string) {
	const token = await connect(name, ["read", "write"]);
	await callTool(token, "update_account", {
		homeCurrency: "EUR",
		country: "IE",
		timezone: "Europe/Dublin",
	});
	return token;
}

const owed = (counterpartyName: string, amount: string, extra: Record<string, unknown> = {}) => ({
	direction: "owed_to_me",
	counterpartyName,
	amount,
	...extra,
});

it("tells the assistant today's date in the user's timezone and refuses future dates", async () => {
	const token = await setUp("Emma");
	const { now } = await callTool(token, "list_debts");
	const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Dublin" }).format(new Date());
	expect(now).toMatchObject({ today, timeZone: "Europe/Dublin" });
	expect(now.weekday).toMatch(/day$/);

	expect(
		await toolError(token, "create_debt", owed("Tom", "20", { lentOn: "2999-01-01" })),
	).toContain(`today is ${today}`);
	const { debt } = await callTool(token, "create_debt", owed("Tom", "20"));
	expect(debt.lentOn).toBe(today);
	expect(
		await toolError(token, "record_payment", {
			debtId: debt.id,
			amount: "5",
			paidOn: "2999-01-01",
		}),
	).toContain("in the future");
});

it("finds debts by the other person's name, and lists the choices when it's unclear", async () => {
	const token = await setUp("Olivia");
	await callTool(token, "create_debt", owed("Tom Walsh", "200", { note: "Concert tickets" }));
	await callTool(token, "create_debt", owed("Søren", "30"));

	const paid = await callTool(token, "record_payment", { person: "tom", amount: "50" });
	expect(paid.debt).toMatchObject({ counterpartyName: "Tom Walsh", balance: { amount: "150.00" } });
	// Accents and partial names both match.
	expect((await callTool(token, "get_debt", { person: "soren" })).counterpartyName).toBe("Søren");

	await callTool(token, "create_debt", owed("Tom Byrne", "15", { confirmDuplicate: true }));
	const ambiguous = await toolError(token, "record_payment", { person: "Tom", amount: "5" });
	expect(ambiguous).toContain("More than one debt matches");
	expect(ambiguous).toContain("Tom Walsh owes the user EUR 150.00");
	expect(ambiguous).toContain("Tom Byrne");
	expect(ambiguous).toContain("Ask the user which one");

	const missing = await toolError(token, "get_debt", { person: "Grace" });
	expect(missing).toContain('no open debt with "Grace"');
	expect(missing).toContain("Tom Walsh");
	expect(await toolError(token, "get_debt", {})).toContain("Say which debt");
});

it("doesn't record a debt or payment twice when the assistant retries", async () => {
	const token = await setUp("Jack");
	const first = await callTool(token, "create_debt", owed("Sarah", "60", { requestId: "req-1" }));
	expect(first.share.code).toBeTruthy();
	const retry = await callTool(token, "create_debt", owed("Sarah", "60", { requestId: "req-1" }));
	expect(retry.debt.id).toBe(first.debt.id);
	expect(retry.share).toBeNull();
	expect(retry.nextSteps[0]).toContain("already recorded");

	// Same debt again without a requestId looks like a repeat...
	expect(await toolError(token, "create_debt", owed("sarah", "60"))).toContain(
		"looks like a repeat",
	);
	// ...unless the user confirms it's a second one.
	const second = await callTool(
		token,
		"create_debt",
		owed("Sarah", "60", { confirmDuplicate: true }),
	);
	expect(second.debt.id).not.toBe(first.debt.id);

	const debtId = first.debt.id;
	const paid = await callTool(token, "record_payment", {
		debtId,
		amount: "10",
		requestId: "pay-1",
	});
	const again = await callTool(token, "record_payment", {
		debtId,
		amount: "10",
		requestId: "pay-1",
	});
	expect(again.payment.id).toBe(paid.payment.id);
	expect(again.debt.balance.amount).toBe("50.00");
	expect(await toolError(token, "record_payment", { debtId, amount: "10" })).toContain(
		"looks like a repeat",
	);
	await callTool(token, "record_payment", { debtId, amount: "10", confirmDuplicate: true });

	await callTool(token, "reply_to_debtor", { debtId, message: "Thanks!" });
	expect(await toolError(token, "reply_to_debtor", { debtId, message: "Thanks!" })).toContain(
		"already sent",
	);
});

it("gives next steps after each action and in the briefing", async () => {
	const token = await setUp("Grace");
	const created = await callTool(token, "create_debt", owed("Tom", "100"));
	expect(created.nextSteps[0]).toContain("link and code");
	expect(created.nextSteps[0]).toContain("language the user speaks");
	expect(created.nextSteps[1]).toContain("paid back");

	const mine = await callTool(token, "create_debt", {
		direction: "owed_by_me",
		counterpartyName: "James",
		amount: "40",
		dueOn: "2099-01-01",
	});
	expect(mine.nextSteps).toEqual([expect.stringContaining("Nothing is shared with James")]);

	const part = await callTool(token, "record_payment", { person: "Tom", amount: "40" });
	expect(part.nextSteps).toEqual(["Tell the user what's left: EUR 60.00."]);
	const rest = await callTool(token, "record_payment", { person: "Tom", amount: "60" });
	expect(rest.nextSteps[0]).toContain("settled");

	const briefing = await callTool(token, "get_briefing");
	expect(briefing.nextSteps).toEqual([expect.stringContaining("Nothing needs the user")]);
});
