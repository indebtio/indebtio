import { env } from "cloudflare:workers";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { base64url } from "../src/crypto.ts";
import { connectSession, Browser } from "./helpers.ts";

afterEach(() => vi.restoreAllMocks());

const json = (value: unknown) => base64url(new TextEncoder().encode(JSON.stringify(value)));

/** Plays Google's token endpoint, which answers with an ID token for this person. */
function mockGoogle(claims: Record<string, unknown>, status = 200) {
	return vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
		const request = new Request(input, init);
		expect(request.url).toBe("https://oauth2.googleapis.com/token");
		const body = new URLSearchParams(await request.text());
		expect(body.get("client_secret")).toBe("test-google-secret");
		expect(body.get("code_verifier")).toBeTruthy();
		const payload = {
			iss: "https://accounts.google.com",
			aud: "test-google-client",
			exp: Math.floor(Date.now() / 1000) + 60,
			...claims,
		};
		return Response.json({ id_token: `${json({})}.${json(payload)}.x` }, { status });
	});
}

/** Goes to Google and comes back, as a browser would. */
async function viaGoogle(browser: Browser, start: () => Promise<Response>, change = "") {
	const toGoogle = new URL((await start()).headers.get("Location")!);
	expect(toGoogle.origin).toBe("https://accounts.google.com");
	expect(toGoogle.searchParams.get("scope")).toBe("openid profile");
	const state = toGoogle.searchParams.get("state")! + change;
	return browser.fetch(`/auth/google/callback?code=abc&state=${state}`, {
		headers: { "Sec-Fetch-Site": "cross-site" },
	});
}
const signIn = (browser: Browser, next = "/account") =>
	viaGoogle(browser, () => browser.fetch(`/auth/google/start?next=${encodeURIComponent(next)}`));
const connectGoogle = (browser: Browser) =>
	viaGoogle(browser, () => browser.fetch("/auth/google/connect", { method: "POST" }));
const create = (browser: Browser, displayName: string) =>
	browser.fetch("/auth/google/create", {
		method: "POST",
		body: new URLSearchParams({ displayName }),
	});
const userCount = async () =>
	(await env.DB.prepare("SELECT COUNT(*) AS n FROM users").first<{ n: number }>())!.n;

it("makes an account only after the person says they're new, then signs them in", async () => {
	mockGoogle({ sub: "g-new", given_name: "Emma" });
	const before = await userCount();
	const browser = new Browser();
	const asked = await signIn(browser, "/authorize?x=1");
	expect(asked.status).toBe(200);
	const html = await asked.text();
	expect(html).toContain('value="Emma"');
	expect(html).toContain("Already have an account?");
	expect(await userCount()).toBe(before);
	expect((await browser.fetch("/account")).status).toBe(302);

	const created = await create(browser, "Em");
	expect(created.status).toBe(303);
	expect(created.headers.get("Location")).toBe("/authorize?x=1");
	const first = await (await browser.fetch("/account")).text();
	expect(first).toContain("Hi Em");
	// No codes at sign-up; the account page suggests a backup until there is one.
	expect(first).toContain("Google is your only way to sign in");
	const made = await browser.fetch("/account/recovery-codes", { method: "POST" });
	expect(await made.text()).toContain("Your new recovery codes");
	expect(await (await browser.fetch("/account")).text()).not.toContain("your only way to sign in");
	// The sign-up can't be completed again.
	expect((await create(browser, "Again")).headers.get("Location")).toContain("expired");
	expect(await userCount()).toBe(before + 1);

	const later = new Browser();
	const back = await signIn(later, "/authorize?x=1");
	expect(back.headers.get("Location")).toBe("/authorize?x=1");
	const account = await (await later.fetch("/account")).text();
	expect(account).toContain("Hi Em");
	expect(account).not.toContain("Connect Google");
});

it("connects Google to an existing account, and only to one", async () => {
	const maja = await connectSession("Maja", ["read"]);
	expect(await (await maja.browser.fetch("/account")).text()).toContain("Connect Google");
	mockGoogle({ sub: "g-maja", given_name: "Maja" });
	const connected = await connectGoogle(maja.browser);
	expect(connected.headers.get("Location")).toBe("/account?google=connected");

	const other = new Browser();
	expect((await signIn(other)).headers.get("Location")).toBe("/account");
	expect(await (await other.fetch("/account")).text()).toContain("Hi Maja");
	vi.restoreAllMocks();

	const tom = await connectSession("Tom", ["read"]);
	mockGoogle({ sub: "g-maja" });
	const taken = await connectGoogle(tom.browser);
	expect(taken.headers.get("Location")).toBe("/account?google=taken");
	expect(await (await tom.browser.fetch("/account?google=taken")).text()).toContain(
		"another Indebtio account",
	);
});

it("doesn't connect Google once the person has signed out", async () => {
	const { browser } = await connectSession("Maja", ["read"]);
	mockGoogle({ sub: "g-signed-out" });
	const response = await viaGoogle(browser, async () => {
		const started = await browser.fetch("/auth/google/connect", { method: "POST" });
		await browser.fetch("/auth/logout", { method: "POST" });
		return started;
	});
	expect(response.headers.get("Location")).toBe("/account?google=failed");
	const row = env.DB.prepare("SELECT 1 FROM credentials WHERE external_id = 'g-signed-out'");
	expect(await row.first()).toBeNull();
	const signedOut = await new Browser().fetch("/auth/google/connect", { method: "POST" });
	expect(signedOut.headers.get("Location")).toBe("/login?next=/account");
});

it("returns to the sign-in page when Google's answer can't be trusted", async () => {
	const failed = async (response: Promise<Response>) => {
		const location = (await response).headers.get("Location");
		expect(location).toContain("/login?next=%2Faccount&error=Google%20sign-in%20didn");
	};
	for (const claims of [
		{ sub: "x", aud: "another-client" },
		{ sub: "x", iss: "https://evil.example" },
		{ sub: "x", exp: 1 },
	]) {
		mockGoogle(claims);
		await failed(signIn(new Browser()));
		vi.restoreAllMocks();
	}
	mockGoogle({ sub: "x" }, 400);
	await failed(signIn(new Browser()));
	vi.restoreAllMocks();

	// A changed state, and cancelling at Google, never reach the token endpoint.
	const google = mockGoogle({ sub: "x" });
	const browser = new Browser();
	await failed(viaGoogle(browser, () => browser.fetch("/auth/google/start"), "x"));
	await browser.fetch("/auth/google/start");
	await failed(browser.fetch("/auth/google/callback?error=access_denied"));
	expect(google).not.toHaveBeenCalled();
});
