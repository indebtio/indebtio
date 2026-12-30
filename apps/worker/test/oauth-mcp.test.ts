import { exports } from "cloudflare:workers";
import { expect, it } from "vite-plus/test";
import { BASE, connect, mcp } from "./helpers.ts";

it("connects an MCP client over OAuth and calls tools", async () => {
	const token = await connect("Lars", ["read", "write"]);

	// The client talks MCP with the token.
	const init = await mcp(token, {
		jsonrpc: "2.0",
		id: 1,
		method: "initialize",
		params: {
			protocolVersion: "2025-06-18",
			capabilities: {},
			clientInfo: { name: "test", version: "1" },
		},
	});
	expect(init.result.serverInfo.name).toBe("Indebtio");
	// Pages are English; what people write can be in any language.
	expect(init.result.instructions).toContain("in any language");

	const tools = await mcp(token, { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
	const described = (name: string) =>
		tools.result.tools.find((t: { name: string }) => t.name === name).description as string;
	for (const name of ["undo_payment", "reply_to_debtor", "respond_to_payment"]) {
		expect(described(name)).toContain("in the user's language");
	}
	expect(described("get_briefing")).toContain("in whatever language they used");
	// Both app directories refuse tools without a title and these hints.
	const hints = (readOnlyHint: boolean, destructiveHint: boolean) =>
		tools.result.tools
			.filter(
				(t: { title?: string; annotations: Record<string, boolean> }) =>
					t.title &&
					t.annotations.openWorldHint === false &&
					t.annotations.readOnlyHint === readOnlyHint &&
					t.annotations.destructiveHint === destructiveHint,
			)
			.map((t: { name: string }) => t.name)
			.sort();
	const reads = [
		"export_data",
		"get_account",
		"get_briefing",
		"get_debt",
		"get_person",
		"list_debts",
		"list_reminders",
	];
	const adds = [
		"create_debt",
		"mark_reminder_sent",
		"record_payment",
		"schedule_reminder",
		"split_bill",
		"spread_payment",
	];
	expect(hints(true, false)).toEqual(reads);
	expect(hints(false, false)).toEqual(adds);
	expect(hints(false, true)).toHaveLength(tools.result.tools.length - reads.length - adds.length);
	expect(tools.result.tools.map((t: { name: string }) => t.name).sort()).toEqual([
		"close_debt",
		"create_debt",
		"delete_debt",
		"export_data",
		"get_account",
		"get_briefing",
		"get_debt",
		"get_person",
		"list_debts",
		"list_reminders",
		"mark_reminder_sent",
		"record_payment",
		"regenerate_access",
		"reply_to_debtor",
		"respond_to_payment",
		"schedule_reminder",
		"split_bill",
		"spread_payment",
		"undo_payment",
		"update_account",
		"update_debt",
		"update_reminder",
	]);

	const updated = await mcp(token, {
		jsonrpc: "2.0",
		id: 3,
		method: "tools/call",
		params: {
			name: "update_account",
			arguments: {
				homeCurrency: "dkk",
				timezone: "Europe/Copenhagen",
			},
		},
	});
	expect(updated.result.structuredContent).toMatchObject({
		displayName: "Lars",
		homeCurrency: "DKK",
		timezone: "Europe/Copenhagen",
		onboardingComplete: true,
	});

	const invalid = await mcp(token, {
		jsonrpc: "2.0",
		id: 4,
		method: "tools/call",
		params: { name: "update_account", arguments: { homeCurrency: "XYZ" } },
	});
	expect(invalid.result?.isError ?? Boolean(invalid.error)).toBe(true);
});

it("lets a read-only connection read but not change the account", async () => {
	const token = await connect("Freja", ["read"]);
	const read = await mcp(token, {
		jsonrpc: "2.0",
		id: 1,
		method: "tools/call",
		params: { name: "get_account", arguments: {} },
	});
	expect(read.result.structuredContent.displayName).toBe("Freja");
	const write = await mcp(token, {
		jsonrpc: "2.0",
		id: 2,
		method: "tools/call",
		params: { name: "update_account", arguments: { homeCurrency: "EUR" } },
	});
	expect(write.result.isError).toBe(true);
	expect(write.result.content[0].text).toContain("read access");
});

it("rejects MCP requests without a token", async () => {
	const response = await exports.default.fetch(
		new Request(`${BASE}/mcp`, { method: "POST", body: "{}" }),
	);
	expect(response.status).toBe(401);
	expect(response.headers.get("WWW-Authenticate")).toContain("resource_metadata=");
});

it("refuses cross-site form posts", async () => {
	const response = await exports.default.fetch(
		new Request(`${BASE}/auth/logout`, {
			method: "POST",
			headers: { Origin: "https://evil.example" },
		}),
	);
	expect(response.status).toBe(403);
});

it("redirects www to the canonical host", async () => {
	const response = await exports.default.fetch(
		new Request("http://www.localhost:5173/login?x=1", { redirect: "manual" }),
	);
	expect(response.status).toBe(301);
	expect(response.headers.get("Location")).toBe("http://localhost:5173/login?x=1");
});

it("accepts our own form posts even when the browser sends Origin: null", async () => {
	// Regression: Allow on the consent page was refused because the browser sent "Origin: null".
	const response = await exports.default.fetch(
		new Request(`${BASE}/auth/logout`, {
			method: "POST",
			redirect: "manual",
			headers: { Origin: "null", "Sec-Fetch-Site": "same-origin" },
		}),
	);
	expect(response.status).toBe(302);
});

it("refuses posts the browser marks as cross-site, whatever Origin says", async () => {
	const response = await exports.default.fetch(
		new Request(`${BASE}/auth/logout`, {
			method: "POST",
			headers: { Origin: BASE, "Sec-Fetch-Site": "cross-site" },
		}),
	);
	expect(response.status).toBe(403);
});
