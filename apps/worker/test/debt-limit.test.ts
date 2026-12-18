import { expect, it } from "vite-plus/test";
import { callTool, connectSession, toolError } from "./helpers.ts";

it("limits how fast one account can record debts", async () => {
	const [maja, tom] = [
		await connectSession("Maja", ["read", "write"]),
		await connectSession("Tom", ["read", "write"]),
	];
	const debt = (n: number) => ({
		direction: "owed_by_me",
		counterpartyName: `Person ${n}`,
		amount: "10",
		currency: "EUR",
	});
	for (let n = 0; n < 20; n++) await callTool(maja.token, "create_debt", debt(n));
	expect(await toolError(maja.token, "create_debt", debt(20))).toContain("wasn't recorded");
	expect((await callTool(maja.token, "list_debts", {})).debts).toHaveLength(20);
	// Everyone has their own limit.
	await callTool(tom.token, "create_debt", debt(0));
});
