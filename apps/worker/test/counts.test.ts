import { expect, it } from "vite-plus/test";
import { countAction, withCounts } from "../src/counts.ts";

it("keeps opted-out and self-hosted requests isolated across awaits", async () => {
	const pending: Promise<unknown>[] = [];
	const ctx = {
		waitUntil(task: Promise<unknown>) {
			pending.push(task);
		},
	};
	const calls: unknown[][] = [];
	const binding = {
		record(...args: unknown[]) {
			calls.push(args);
			throw new Error("offline");
		},
	};
	const url = "https://indebt.io/mcp?secret=test";
	const skipped = async () => {
		await Promise.resolve();
		countAction("signup");
	};
	await Promise.all([
		withCounts(new Request(url), undefined, ctx, skipped),
		withCounts(new Request("https://example.org"), binding, ctx, skipped),
		...["Sec-GPC", "DNT"].map((header) =>
			withCounts(new Request(url, { headers: { [header]: "1" } }), binding, ctx, skipped),
		),
		withCounts(new Request(url), binding, ctx, async () => {
			await Promise.resolve();
			countAction("debt_recorded", 3);
		}),
	]);
	await Promise.all(pending);
	expect(calls).toEqual([["debt_recorded", 3]]);
});

it("reports only a successful debt transaction, excluding retries and rejected inputs", async () => {
	const { env } = await import("cloudflare:workers");
	const { createUser } = await import("../src/db/users.ts");
	const { createDebt } = await import("../src/core/debts.ts");
	const user = await createUser(env.DB, "Example");
	const links = { baseUrl: "https://example.test", key: "" };
	const input = {
		direction: "owed_by_me" as const,
		counterpartyName: "Example person",
		amount: "25",
		currency: "DKK",
		requestId: "counting-test",
	};
	const pending: Promise<unknown>[] = [];
	const calls: unknown[][] = [];
	const binding = {
		record(...args: unknown[]) {
			calls.push(args);
		},
	};
	await withCounts(
		new Request("https://indebt.io/mcp"),
		binding,
		{
			waitUntil(p) {
				pending.push(p);
			},
		},
		async () => {
			expect((await createDebt(env.DB, user, input, links)).repeated).toBe(false);
			expect((await createDebt(env.DB, user, input, links)).repeated).toBe(true);
			await expect(createDebt(env.DB, user, { ...input, amount: "-1" }, links)).rejects.toThrow();
		},
	);
	await Promise.all(pending);
	expect(calls).toEqual([["debt_recorded", 1]]);
});
