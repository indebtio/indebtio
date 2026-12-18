import { env } from "cloudflare:workers";
import { expect, it } from "vite-plus/test";
import { addGoogle } from "../src/db/users.ts";
import { Browser, callTool, connectSession, mcp } from "./helpers.ts";

const post = (fields: Record<string, string>) => ({
	method: "POST",
	body: new URLSearchParams(fields),
});

it("lists connected assistants and disconnects one for good", async () => {
	const { token, browser, clientId } = await connectSession("Maja", ["read", "write"]);
	const other = await connectSession("Tom", ["read"]);
	const html = await (await browser.fetch("/account")).text();
	expect(html).toContain("<strong>Test Assistant</strong>");
	expect(html).toContain("Can read and change your debts");
	const grantId = /name="grantId" value="([^"]+)"/.exec(html)![1]!;

	// Someone else's grant id does nothing.
	await other.browser.fetch("/account/assistants/remove", post({ grantId }));
	await callTool(token, "get_account");

	const removed = await browser.fetch("/account/assistants/remove", post({ grantId }));
	expect(removed.headers.get("Location")).toBe("/account?assistant=removed");
	await expect(
		mcp(token, {
			jsonrpc: "2.0",
			id: 1,
			method: "tools/call",
			params: { name: "get_account", arguments: {} },
		}),
	).rejects.toThrow();
	expect(await (await browser.fetch("/account")).text()).toContain("None yet.");

	// The browser remembered approving it, but has to ask again.
	const again = await browser.fetch(
		`/authorize?${new URLSearchParams({
			response_type: "code",
			client_id: clientId,
			redirect_uri: "https://assistant.example/callback",
			scope: "read write",
			state: "s",
			code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
			code_challenge_method: "S256",
			resource: "http://localhost:5173/mcp",
		}).toString()}`,
	);
	expect(again.status).toBe(200);
	expect(await again.text()).toContain("to use your Indebtio account?");
});

it("disconnects Google unless it's the only way to sign in", async () => {
	const { browser, userId } = await connectSession("Maja", ["read"]);
	await addGoogle(env.DB, userId, "g-remove");
	expect(await (await browser.fetch("/account")).text()).toContain("Disconnect Google");
	const codes = env.DB.prepare("DELETE FROM credentials WHERE user_id = ? AND type = ?");
	const saved = await env.DB.prepare(
		"SELECT * FROM credentials WHERE user_id = ? AND type = 'recovery_code' AND used_at IS NULL LIMIT 1",
	)
		.bind(userId)
		.first<{ external_id: string }>();
	await codes.bind(userId, "recovery_code").run();
	const remove = () => browser.fetch("/account/google/remove", post({}));
	expect((await remove()).headers.get("Location")).toBe("/account?google=needed");
	expect(await (await browser.fetch("/account")).text()).not.toContain("Disconnect Google");

	await env.DB.prepare(
		"INSERT INTO credentials (id, user_id, type, external_id) VALUES ('rc', ?, 'recovery_code', ?)",
	)
		.bind(userId, saved!.external_id)
		.run();
	expect((await remove()).headers.get("Location")).toBe("/account?google=removed");
	expect((await new Browser().fetch("/account")).status).toBe(302);
});
