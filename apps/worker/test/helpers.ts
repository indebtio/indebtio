import { env, exports } from "cloudflare:workers";
import { expect } from "vite-plus/test";
import { base64url } from "../src/crypto.ts";
import { createUser, regenerateRecoveryCodes } from "../src/db/users.ts";

export const BASE = "http://localhost:5173";

/** A minimal browser: keeps cookies and sends Origin on non-GET requests. */
export class Browser {
	cookies = new Map<string, string>();
	// Each browser gets its own IP, so the sign-in rate limit applies per test browser.
	ip = `10.0.${Math.floor(Math.random() * 256)}.${Math.floor(Math.random() * 256)}`;

	async fetch(path: string, init: RequestInit = {}): Promise<Response> {
		const headers = new Headers(init.headers);
		if (this.cookies.size)
			headers.set("Cookie", [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; "));
		if (init.method && init.method !== "GET") headers.set("Origin", BASE);
		if (!headers.has("Sec-Fetch-Site")) headers.set("Sec-Fetch-Site", "same-origin");
		headers.set("CF-Connecting-IP", this.ip);
		const response = await exports.default.fetch(
			new Request(new URL(path, BASE), { ...init, headers, redirect: "manual" }),
		);
		for (const cookie of response.headers.getSetCookie()) {
			const [pair = "", ...attributes] = cookie.split(";");
			const [name = "", value] = pair.split("=");
			const expired = attributes.some((a) => /max-age=0/i.test(a.trim()));
			if (expired || !value) this.cookies.delete(name.trim());
			else this.cookies.set(name.trim(), value);
		}
		return response;
	}

	async json<T>(path: string, body: unknown): Promise<{ status: number; data: T }> {
		const response = await this.fetch(path, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(body),
		});
		return { status: response.status, data: (await response.json()) as T };
	}
}

export async function mcp(token: string, body: unknown): Promise<any> {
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
export async function connect(name: string, grant: string[]): Promise<string> {
	return (await connectSession(name, grant)).token;
}

/** Runs /authorize for an existing browser and returns the response (consent page or redirect). */
export async function authorize(browser: Browser, clientId: string, scope: string) {
	const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
	const challenge = base64url(
		new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))),
	);
	const url = `/authorize?${new URLSearchParams({
		response_type: "code",
		client_id: clientId,
		redirect_uri: "https://assistant.example/callback",
		scope,
		state: "xyz",
		code_challenge: challenge,
		code_challenge_method: "S256",
		resource: `${BASE}/mcp`,
	}).toString()}`;
	return { response: await browser.fetch(url), verifier };
}

/** Exchanges an authorization code for an access token and returns its granted scope. */
export async function exchange(clientId: string, location: string, verifier: string) {
	const code = new URL(location).searchParams.get("code")!;
	const response = await exports.default.fetch(
		new Request(`${BASE}/oauth/token`, {
			method: "POST",
			headers: { "Content-Type": "application/x-www-form-urlencoded" },
			body: new URLSearchParams({
				grant_type: "authorization_code",
				code,
				redirect_uri: "https://assistant.example/callback",
				client_id: clientId,
				code_verifier: verifier,
				resource: `${BASE}/mcp`,
			}),
		}),
	);
	expect(response.status).toBe(200);
	return (await response.json()) as { access_token: string; scope: string };
}

/** Like connect, and also returns the signed-in browser and the user's id. */
export async function connectSession(
	name: string,
	grant: string[],
	/** What the client asks for. MCP clients such as Claude ask only for "read". */
	requested = "read write",
): Promise<{ token: string; browser: Browser; userId: string; clientId: string }> {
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
		scope: requested,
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
	return { token, browser, userId: user.id, clientId };
}

/** Calls one MCP tool and returns its structured result; fails the test on a tool error. */
export async function callTool(
	token: string,
	name: string,
	args: Record<string, unknown> = {},
): Promise<any> {
	const response = await mcp(token, {
		jsonrpc: "2.0",
		id: 1,
		method: "tools/call",
		params: { name, arguments: args },
	});
	expect(response.result?.isError, JSON.stringify(response)).toBeFalsy();
	return response.result.structuredContent;
}

/** Calls one MCP tool that should fail and returns its error text. */
export async function toolError(
	token: string,
	name: string,
	args: Record<string, unknown> = {},
): Promise<string> {
	const response = await mcp(token, {
		jsonrpc: "2.0",
		id: 1,
		method: "tools/call",
		params: { name, arguments: args },
	});
	expect(response.result?.isError ?? Boolean(response.error), JSON.stringify(response)).toBe(true);
	return response.result?.content?.[0]?.text ?? response.error?.message ?? "";
}
