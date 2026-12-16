import { expect, it } from "vite-plus/test";
import { SoftwareAuthenticator } from "./authenticator.ts";
import { BASE, Browser } from "./helpers.ts";

type Options = { challenge: string; user: { id: string } };

async function signUp(browser: Browser, authenticator: SoftwareAuthenticator, name: string) {
	const options = await browser.json<Options>("/auth/passkey/register/options", {
		displayName: name,
		next: "/account",
	});
	expect(options.status).toBe(200);
	return browser.json<{ codes: string[]; next: string; error?: string }>(
		"/auth/passkey/register/verify",
		await authenticator.create(options.data),
	);
}

it("signs up with a passkey, gets recovery codes and lands signed in", async () => {
	const browser = new Browser();
	const passkey = new SoftwareAuthenticator(BASE);
	const result = await signUp(browser, passkey, "Mette");
	expect(result.status, result.data.error).toBe(200);
	expect(result.data.codes).toHaveLength(10);
	expect(result.data.next).toBe("/account");

	const account = await browser.fetch("/account");
	expect(account.status).toBe(200);
	const html = await account.text();
	expect(html).toContain("Hi Mette");
	expect(html).toMatch(/Passkeys<\/span><span class="ledger-amount">1</);
	expect(html).toMatch(/Unused recovery codes<\/span><span class="ledger-amount">10</);
});

it("signs in with the passkey in a new browser, and rejects a bad signature", async () => {
	const passkey = new SoftwareAuthenticator(BASE);
	await signUp(new Browser(), passkey, "Søren");

	const browser = new Browser();
	const options = await browser.json<Options>("/auth/passkey/login/options", {
		next: "/authorize?x=1",
	});
	const signedIn = await browser.json<{ next: string; error?: string }>(
		"/auth/passkey/login/verify",
		await passkey.get(options.data),
	);
	expect(signedIn.status, signedIn.data.error).toBe(200);
	expect(signedIn.data.next).toBe("/authorize?x=1");
	expect(await (await browser.fetch("/account")).text()).toContain("Hi Søren");

	const attacker = new Browser();
	const attackOptions = await attacker.json<Options>("/auth/passkey/login/options", {});
	const forged = await attacker.json<{ error: string }>(
		"/auth/passkey/login/verify",
		await passkey.get(attackOptions.data, true),
	);
	expect(forged.status).toBe(400);
	expect((await attacker.fetch("/account")).status).toBe(302);
});

it("can't replay a sign-in: each challenge works once", async () => {
	const passkey = new SoftwareAuthenticator(BASE);
	await signUp(new Browser(), passkey, "Ida");
	const browser = new Browser();
	const options = await browser.json<Options>("/auth/passkey/login/options", {});
	const assertion = await passkey.get(options.data);
	expect((await browser.json("/auth/passkey/login/verify", assertion)).status).toBe(200);
	expect((await browser.json("/auth/passkey/login/verify", assertion)).status).toBe(400);
});

it("adds a second passkey to a signed-in account", async () => {
	const browser = new Browser();
	await signUp(browser, new SoftwareAuthenticator(BASE), "Ole");
	const options = await browser.json<Options>("/auth/passkey/add/options", {});
	expect(options.status).toBe(200);
	const added = await browser.json<{ next: string; error?: string }>(
		"/auth/passkey/add/verify",
		await new SoftwareAuthenticator(BASE).create(options.data),
	);
	expect(added.status, added.data.error).toBe(200);
	expect(await (await browser.fetch("/account")).text()).toMatch(
		/Passkeys<\/span><span class="ledger-amount">2</,
	);
});

it("refuses a passkey made for another site", async () => {
	const browser = new Browser();
	const options = await browser.json<Options>("/auth/passkey/register/options", {
		displayName: "Eve",
	});
	const wrongSite = new SoftwareAuthenticator("https://evil.example");
	const result = await browser.json<{ error: string }>(
		"/auth/passkey/register/verify",
		await wrongSite.create(options.data),
	);
	expect(result.status).toBe(400);
});

it("refuses a sign-in signed for another site", async () => {
	const passkey = new SoftwareAuthenticator(BASE);
	await signUp(new Browser(), passkey, "Kim");
	const browser = new Browser();
	const options = await browser.json<Options>("/auth/passkey/login/options", {});
	const assertion = await passkey.get(options.data);
	const clientData = JSON.parse(
		atob(assertion.response.clientDataJSON.replaceAll("-", "+").replaceAll("_", "/")),
	);
	clientData.origin = "https://evil.example";
	assertion.response.clientDataJSON = btoa(JSON.stringify(clientData))
		.replaceAll("+", "-")
		.replaceAll("/", "_")
		.replace(/=+$/, "");
	expect((await browser.json("/auth/passkey/login/verify", assertion)).status).toBe(400);
});

it("rate-limits sign-in attempts per IP", async () => {
	const browser = new Browser();
	const statuses: number[] = [];
	for (let i = 0; i < 22; i++) {
		statuses.push(
			(await browser.fetch("/auth/passkey/login/options", { method: "POST", body: "{}" })).status,
		);
	}
	expect(statuses.slice(0, 20).every((s) => s === 200)).toBe(true);
	expect(statuses.at(-1)).toBe(429);
});
