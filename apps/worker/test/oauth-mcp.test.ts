import { exports, env } from "cloudflare:workers";
import { expect, it } from "vite-plus/test";
import { base64url } from "../src/crypto.ts";
import { createUser, regenerateRecoveryCodes } from "../src/db/users.ts";
import { BASE, Browser } from "./helpers.ts";

async function mcp(token: string, body: unknown): Promise<any> {
	const response = await exports.default.fetch(
		new Request(`${BASE}/mcp`, {
			method: "POST",
			headers: {
				Host: "localhost:5173",
				Authorization: `Bearer ${token}`,
				"Content-Type": "application/json",
				Accept: "application/json, text/event-stream",
				"MCP-Protocol-Version": "2025-06-18",
			},
			body: JSON.stringify(body),
		}),
	);
	const text = await response.text();
	expect(response.status, text + JSON.stringify([...response.headers])).toBe(200);
	// Responses may be plain JSON or a single server-sent event.
	const json = text.startsWith("{")
		? text
		: text
				.split("\n")
				.find((line) => line.startsWith("data: "))!
				.slice(6);
	return JSON.parse(json);
}

/**
 * Runs the whole connection flow a real assistant goes through and returns
 * its access token: client registration, /authorize with PKCE, sign-in with a
 * recovery code, consent (granting `grant`), and the token exchange.
 */
async function connect(name: string, grant: string[]): Promise<string> {
	const user = await createUser(env.DB, name);
	const [code] = await regenerateRecoveryCodes(env.DB, user.id);

	// 1. An MCP client registers itself (dynamic client registration).
	const registration = await exports.default.fetch(
		new Request(`${BASE}/oauth/register`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				client_name: "Test Assistant",
				redirect_uris: ["https://assistant.example/callback"],
				token_endpoint_auth_method: "none",
			}),
		}),
	);
	expect(registration.status).toBe(201);
	const { client_id: clientId } = (await registration.json()) as { client_id: string };

	// 2. It sends the user to /authorize with PKCE.
	const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
	const challenge = base64url(
		new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))),
	);
	const authorizeUrl = `/authorize?${new URLSearchParams({
		response_type: "code",
		client_id: clientId,
		redirect_uri: "https://assistant.example/callback",
		scope: "read write",
		state: "xyz",
		code_challenge: challenge,
		code_challenge_method: "S256",
		resource: `${BASE}/mcp`,
	}).toString()}`;

	const browser = new Browser();
	const toLogin = await browser.fetch(authorizeUrl);
	expect(toLogin.status).toBe(302);
	expect(toLogin.headers.get("Location")).toMatch(/^\/login\?next=/);

	// The sign-in page names the app that is connecting, and is a standards-mode page.
	const loginHtml = await (await browser.fetch(toLogin.headers.get("Location")!)).text();
	expect(loginHtml.startsWith("<!DOCTYPE html>")).toBe(true);
	expect(loginHtml).toContain("<strong>Test Assistant</strong> wants to connect");

	// 3. The user signs in with a recovery code, which can only be used once.
	const signIn = await browser.fetch("/auth/recovery", {
		method: "POST",
		body: new URLSearchParams({ code: code!.toLowerCase(), next: authorizeUrl }),
	});
	expect(signIn.headers.get("Location")).toBe("/account?recovered=1");
	const reused = await new Browser().fetch("/auth/recovery", {
		method: "POST",
		body: new URLSearchParams({ code: code! }),
	});
	expect(reused.headers.get("Location")).toMatch(/^\/login\?.*error=/);

	// 4. The consent page names the client and where the tokens go.
	const consent = await browser.fetch(authorizeUrl);
	expect(consent.status).toBe(200);
	const html = await consent.text();
	expect(html).toContain("Test Assistant");
	expect(html).toContain("assistant.example");
	// "read" is always needed, so it is fixed rather than a checkbox that could break the connection.
	expect(html).toContain('<input type="hidden" name="scope" value="read"');
	expect(html).not.toContain('type="checkbox" name="scope" value="read"');
	const handle = html.match(/name="handle" value="([^"]+)"/)![1]!;

	// 5. The user allows access; the client gets a code, then tokens.
	const approve = await browser.fetch("/authorize", {
		method: "POST",
		body: new URLSearchParams([
			["handle", handle],
			["decision", "approve"],
			...grant.map((scope) => ["scope", scope]),
		]),
	});
	expect(approve.status).toBe(302);
	const redirect = new URL(approve.headers.get("Location")!);
	expect(redirect.origin + redirect.pathname).toBe("https://assistant.example/callback");
	expect(redirect.searchParams.get("state")).toBe("xyz");

	const tokenResponse = await exports.default.fetch(
		new Request(`${BASE}/oauth/token`, {
			method: "POST",
			headers: { "Content-Type": "application/x-www-form-urlencoded" },
			body: new URLSearchParams({
				grant_type: "authorization_code",
				code: redirect.searchParams.get("code")!,
				redirect_uri: "https://assistant.example/callback",
				client_id: clientId,
				code_verifier: verifier,
				resource: `${BASE}/mcp`,
			}),
		}),
	);
	expect(tokenResponse.status).toBe(200);
	const { access_token: token } = (await tokenResponse.json()) as { access_token: string };
	return token;
}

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

	const tools = await mcp(token, { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
	expect(tools.result.tools.map((t: { name: string }) => t.name).sort()).toEqual([
		"get_account",
		"update_account",
	]);

	const updated = await mcp(token, {
		jsonrpc: "2.0",
		id: 3,
		method: "tools/call",
		params: {
			name: "update_account",
			arguments: {
				homeCurrency: "dkk",
				country: "dk",
				timezone: "Europe/Copenhagen",
				locale: "da-DK",
			},
		},
	});
	expect(updated.result.structuredContent).toMatchObject({
		displayName: "Lars",
		homeCurrency: "DKK",
		country: "DK",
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
