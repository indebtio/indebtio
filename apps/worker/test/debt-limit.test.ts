import { expect, it } from "vite-plus/test";
import { callTool, connectSession, mcp } from "./helpers.ts";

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
	const record = async (n: number) => {
		const args = { name: "create_debt", arguments: debt(n) };
		const call = { jsonrpc: "2.0", id: 1, method: "tools/call", params: args };
		const { result } = await mcp(maja.token, call);
		if (result.isError) expect(result.content[0].text).toContain("wasn't recorded");
		return !result.isError;
	};
	let recorded = 0;
	// The count starts over on the minute, so a run that crosses one gets up to 20 more.
	while (recorded <= 40 && (await record(recorded))) recorded++;
	expect(recorded).toBeGreaterThanOrEqual(20);
	expect(recorded).toBeLessThanOrEqual(40);
	expect((await callTool(maja.token, "list_debts", {})).debts).toHaveLength(recorded);
	// Everyone has their own limit.
	await callTool(tom.token, "create_debt", debt(0));
});
