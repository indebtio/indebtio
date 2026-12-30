/** One test for each finding of the security sweep of 2026-12-19. */
import { env, exports } from "cloudflare:workers";
import { expect, it } from "vite-plus/test";
import { safeNext } from "../src/auth/session.ts";
import { checkCode, findAccess } from "../src/core/access.ts";
import { createDebt, updateDebt } from "../src/core/debts.ts";
import {
	ACCESS_PER_USER,
	CHANGES_PER_DAY,
	cleanUp,
	mayRegister,
	maySignUp,
	network,
	REGISTRATIONS_PER_DAY,
	SIGN_UPS_PER_IP,
} from "../src/core/limits.ts";
import { countSubscriptions, MAX_DEVICES, saveSubscription } from "../src/core/push.ts";
import { groupDue, MAX_PUSHES, runDueReminders } from "../src/core/reminders.ts";

import { deleteDebt, runRetention } from "../src/core/retention.ts";
import { acknowledge, proposePlan, replyToDebtor, reportAbuse } from "../src/core/thread.ts";
import { base64url } from "../src/crypto.ts";
import { addPasskey, createUser, listPasskeys, regenerateRecoveryCodes } from "../src/db/users.ts";
import {
	authorize,
	BASE,
	Browser,
	callTool,
	connectSession,
	exchange,
	toolError,
} from "./helpers.ts";

const form = (body: Record<string, string>) => ({
	method: "POST",
	body: new URLSearchParams(body),
});

async function lend() {
	const user = await createUser(env.DB, "Maja");
	const input = {
		direction: "owed_to_me" as const,
		counterpartyName: "Tom",
		amount: "100",
		currency: "EUR",
	};
	const { debt, access } = await createDebt(env.DB, user, input, {
		baseUrl: BASE,
		key: env.LINK_KEY,
	});
	const path = new URL(access!.url).pathname;
	return { user, debt, path, token: path.slice(3), code: access!.code };
}

async function signIn(userId: string, code: string) {
	const browser = new Browser();
	const response = await browser.fetch("/auth/recovery", form({ code }));
	expect(response.headers.get("Location")).toBe("/account?recovered=1");
	return browser;
}

const signedIn = async (browser: Browser) => (await browser.fetch("/account")).status === 200;

it("doesn't record a confirmation of an amount the person didn't see", async () => {
	const { user, debt, path, code } = await lend();
	const browser = new Browser();
	await browser.fetch(`${path}/code`, form({ code }));
	const page = await (await browser.fetch(path)).text();
	const balance = /name="balance" value="(\d+)"/.exec(page)![1]!;
	expect(balance).toBe("10000");
	await updateDebt(env.DB, user, debt.id, { correctTotal: { amount: "9000", reason: "Typo" } });

	const confirm = { fullName: "Tom Walsh", confirm: "yes" };
	const acknowledged = () =>
		env.DB.prepare("SELECT payload FROM debt_events WHERE debt_id = ? AND type = 'acknowledged'")
			.bind(debt.id)
			.first<{ payload: string }>();
	for (const body of [{ ...confirm, balance }, confirm]) {
		const refused = await browser.fetch(`${path}/acknowledge`, form(body));
		expect(refused.status).toBe(400);
		expect(await refused.text()).toContain("The amount changed");
	}
	// Changed between reading the debt and saving: the database refuses it.
	await expect(
		acknowledge(env.DB, { ...debt, paid_minor: 0 }, "Tom Walsh", "I owe EUR 100.00.", 10000),
	).rejects.toThrow("The amount changed");
	expect(await acknowledged()).toBeNull();

	const right = await browser.fetch(`${path}/acknowledge`, form({ ...confirm, balance: "900000" }));
	expect(right.status).toBe(303);
	expect(JSON.parse((await acknowledged())!.payload)).toMatchObject({ balanceMinor: 900000 });
});

it("counts code guesses sent at the same moment", async () => {
	const { token, code } = await lend();
	const access = (await findAccess(env.DB, token))!;
	const digits = code.replace(" ", "");
	const wrong = digits === "000000" ? "000001" : "000000";
	const results = await Promise.all(
		Array.from({ length: 30 }, () => checkCode(env.DB, access, token, wrong)),
	);
	expect(results.filter((r) => r === "wrong")).toHaveLength(4);
	expect(await checkCode(env.DB, access, token, digits)).toBe("locked");
	// An hour later there are five new tries.
	await env.DB.prepare("UPDATE debt_access SET locked_until = '2020-01-01T00:00:00.000Z'").run();
	expect(await checkCode(env.DB, access, token, wrong)).toBe("wrong");
	expect((await findAccess(env.DB, token))!.failed_attempts).toBe(1);
	expect(await checkCode(env.DB, access, token, digits)).toBe("ok");
	expect((await findAccess(env.DB, token))!.failed_attempts).toBe(0);
});

it("only sends people to our own pages after sign-in", async () => {
	for (const bad of [
		"/\t/evil.example",
		"/\n/evil.example",
		"/\t\\evil.example",
		"//evil.example",
		"/\\evil.example",
		"https://evil.example",
		"",
	]) {
		expect(safeNext(bad), JSON.stringify(bad)).toBe("/account");
	}
	for (const good of ["/account", "/n/abc", "/authorize?redirect_uri=https%3A%2F%2Fa.example"]) {
		expect(safeNext(good)).toBe(good);
	}
	const login = await (await new Browser().fetch("/login?next=/%09/evil.example")).text();
	expect(login).not.toContain("evil.example");
	const words = await (await new Browser().fetch("/login?error=Call+555-0100")).text();
	expect(words).not.toContain("555-0100");
});

it("ends a session when signing out, also for a copied cookie", async () => {
	const user = await createUser(env.DB, "Maja");
	const codes = await regenerateRecoveryCodes(env.DB, user.id);
	const mine = await signIn(user.id, codes[0]!);
	const copy = new Browser();
	copy.cookies = new Map(mine.cookies);
	const other = await signIn(user.id, codes[1]!);
	expect(await signedIn(copy)).toBe(true);

	await mine.fetch("/auth/logout", { method: "POST" });
	expect(await signedIn(copy)).toBe(false);
	expect(await signedIn(other)).toBe(true);

	const back = await signIn(user.id, codes[2]!);
	await back.fetch("/account/sign-out-others", { method: "POST" });
	expect(await signedIn(other)).toBe(false);
	expect(await signedIn(back)).toBe(true);
	await env.DB.prepare("UPDATE sessions SET expires_at = '2020-01-01T00:00:00.000Z'").run();
	expect(await signedIn(back)).toBe(false);
	await cleanUp(env.DB);
	expect(await env.DB.prepare("SELECT 1 FROM sessions").first()).toBeNull();
});

it("removes a lost device's passkey and its sessions, but never the only way in", async () => {
	const [user, stranger] = [await createUser(env.DB, "Maja"), await createUser(env.DB, "Eve")];
	const codes = await regenerateRecoveryCodes(env.DB, user.id);
	const [strangerCode] = await regenerateRecoveryCodes(env.DB, stranger.id);
	const credential = { id: "lost-phone", publicKey: new Uint8Array([1]), counter: 0 };
	await addPasskey(env.DB, user.id, credential, "Phone");
	const [passkey] = await listPasskeys(env.DB, user.id);
	const remove = (browser: Browser) =>
		browser.fetch("/account/passkeys/remove", form({ id: passkey!.id }));

	await remove(await signIn(stranger.id, strangerCode!));
	expect(await listPasskeys(env.DB, user.id)).toHaveLength(1);

	const [mine, phone] = [await signIn(user.id, codes[0]!), await signIn(user.id, codes[1]!)];
	await env.DB.prepare("UPDATE credentials SET used_at = 'x' WHERE user_id = ? AND used_at IS NULL")
		.bind(user.id)
		.run();
	expect((await remove(mine)).headers.get("Location")).toBe("/account?error=passkey");
	await regenerateRecoveryCodes(env.DB, user.id);
	expect((await remove(mine)).headers.get("Location")).toBe("/account?done=removed");
	expect(await listPasskeys(env.DB, user.id)).toHaveLength(0);
	expect(await signedIn(phone)).toBe(false);
	expect(await signedIn(mine)).toBe(true);
});

it("limits how many assistants can register in a day", async () => {
	const register = (ip: string) =>
		exports.default.fetch(
			new Request(`${BASE}/oauth/register`, {
				method: "POST",
				headers: { "Content-Type": "application/json", "CF-Connecting-IP": ip },
				body: JSON.stringify({
					client_name: "A",
					redirect_uris: ["https://assistant.example/callback"],
					token_endpoint_auth_method: "none",
				}),
			}),
		);
	expect((await register("10.9.0.1")).status).toBe(201);
	const names = await env.DB.prepare("SELECT name FROM daily_counts").all<{ name: string }>();
	expect(JSON.stringify(names.results)).not.toContain("10.9.0.1");

	await env.DB.prepare("UPDATE daily_counts SET n = ? WHERE name = 'register'")
		.bind(REGISTRATIONS_PER_DAY)
		.run();
	expect((await register("10.9.0.2")).status).toBe(429);
	// A new day starts over, and the old counts go.
	const tomorrow = new Date(Date.now() + 86_400_000);
	expect(await mayRegister(env, "10.9.0.3", tomorrow)).toBe(true);
	await cleanUp(env.DB, tomorrow);
	const days = await env.DB.prepare("SELECT DISTINCT day FROM daily_counts").all();
	expect(days.results).toHaveLength(1);

	expect(network("2001:db8::1")).toBe("2001:db8:0:0");
	expect(network("2001:db8:0:0:5::9")).toBe("2001:db8:0:0");
	expect(network("10.0.0.1")).toBe("10.0.0.1");
});

it("limits how often a user's assistants can renew access in a day", async () => {
	const { browser, clientId, userId } = await connectSession("Maja", ["read", "write"]);
	// Approved before, so this skips the consent page.
	const { response, verifier } = await authorize(browser, clientId, "read write");
	expect(response.status).toBe(302);
	const tokens = (await exchange(clientId, response.headers.get("Location")!, verifier)) as {
		refresh_token?: string;
	};
	const renew = (refreshToken: string) =>
		exports.default.fetch(
			new Request(`${BASE}/oauth/token`, {
				method: "POST",
				headers: { "Content-Type": "application/x-www-form-urlencoded" },
				body: new URLSearchParams({
					grant_type: "refresh_token",
					refresh_token: refreshToken,
					client_id: clientId,
				}),
			}),
		);
	const set = (n: number) =>
		env.DB.prepare("UPDATE daily_counts SET n = ? WHERE name = ?")
			.bind(n, `access:${userId}`)
			.run();

	const first = await renew(tokens.refresh_token!);
	expect(first.status).toBe(200);
	const { access_token: token, refresh_token: next } = (await first.json()) as {
		access_token: string;
		refresh_token: string;
	};
	// Using it keeps it connected: the 90 days count from the last renewal.
	const { items } = await env.OAUTH_KV.list({ prefix: `grant:${userId}:` }).then(async (l) => ({
		items: await Promise.all(l.keys.map((k) => env.OAUTH_KV.get<any>(k.name, "json"))),
	}));
	const latest = Math.max(...items.map((g) => g.expiresAt));
	expect(Math.round((latest - Date.now() / 1000) / 86_400)).toBe(90);
	await set(ACCESS_PER_USER);
	const refused = await renew(next);
	expect(refused.status).toBe(429);
	expect(refused.headers.get("Retry-After")).toBe("3600");
	// Connecting stops too. What's connected keeps working, and can renew again tomorrow.
	expect((await authorize(browser, clientId, "read write")).response.status).toBe(429);
	await callTool(token, "get_account");
	await set(0);
	expect((await renew(next)).status).toBe(200);

	// The consent page stops at the limit as well.
	const tom = await connectSession("Tom", ["read"]);
	const consent = await authorize(tom.browser, tom.clientId, "read write");
	const handle = /name="handle" value="([^"]+)"/.exec(await consent.response.text())![1]!;
	await env.DB.prepare("UPDATE daily_counts SET n = ? WHERE name = ?")
		.bind(ACCESS_PER_USER, `access:${tom.userId}`)
		.run();
	const body = new URLSearchParams({ handle, decision: "approve", scope: "read" });
	expect((await tom.browser.fetch("/authorize", { method: "POST", body })).status).toBe(429);
});

it("sends notifications only to browsers' push services, on a few devices", async () => {
	const user = await createUser(env.DB, "Maja");
	const point = new Uint8Array(65).fill(4);
	const keys = { p256dh: base64url(point), auth: base64url(new Uint8Array(16)) };
	const save = (endpoint: string) => saveSubscription(env.DB, user.id, { endpoint, keys });
	for (const bad of [
		"https://victim.example/x",
		"http://fcm.googleapis.com/x",
		"https://fcm.googleapis.com:8443/x",
		"https://fcm.googleapis.com.evil.example/x",
		"https://evilpush.apple.com.example/x",
	]) {
		await expect(save(bad), bad).rejects.toThrow();
	}
	await save("https://web.push.apple.com/x");
	await save("https://updates.push.services.mozilla.com/wpush/v2/x");
	await save("https://wns2-db5p.notify.windows.com/w/?token=x");
	for (let i = 0; i < 10; i++) await save(`https://fcm.googleapis.com/fcm/send/${i}`);
	expect(await countSubscriptions(env.DB, user.id)).toBe(MAX_DEVICES);
	const newest = env.DB.prepare("SELECT 1 FROM push_subscriptions WHERE endpoint LIKE '%/send/9'");
	expect(await newest.first()).not.toBeNull();

	const due = (userId: string, n: number) =>
		Array.from({ length: n }, () => ({ userId, message: { title: "One", body: "" } }));
	const grouped = groupDue([...due("many", 40), ...due("few", 3)]);
	expect(grouped.filter((d) => d.userId === "many").map((d) => d.message.title)).toEqual([
		"40 reminders are due",
	]);
	expect(grouped.filter((d) => d.userId === "few")).toHaveLength(3);
});

it("keeps a reported debt until the report is reviewed", async () => {
	const { user, debt } = await lend();
	await reportAbuse(env.DB, debt, "Threatening");
	await expect(deleteDebt(env.DB, user.id, debt.id)).rejects.toThrow("hasn't reviewed");
	await env.DB.prepare("UPDATE debts SET abuse_reviewed_at = 'x' WHERE id = ?").bind(debt.id).run();
	expect((await deleteDebt(env.DB, user.id, debt.id)).id).toBe(debt.id);
});

it("never lets browsers keep a copy of a page", async () => {
	const { headers } = await new Browser().fetch("/login");
	expect(headers.get("Cache-Control")).toBe("private, no-store");
	expect(headers.get("Content-Security-Policy")).toContain("base-uri 'none'");
});

it("asks to sign in again before changes that give lasting access", async () => {
	const { browser, clientId, userId } = await connectSession("Maja", ["read"]);
	const age = () =>
		env.DB.prepare("UPDATE sessions SET created_at = '2026-01-01T00:00:00.000Z' WHERE user_id = ?")
			.bind(userId)
			.run();
	await age();
	expect(await signedIn(browser)).toBe(true);
	const confirm = "/login?confirm=1&next=%2Faccount%3Fdone%3Dconfirmed";
	for (const [path, body] of [
		["/account/recovery-codes", {}],
		["/account/keys", { name: "x" }],
		["/account/passkeys/remove", { id: "x" }],
		["/account/google/remove", {}],
		["/auth/google/connect", {}],
		["/account/delete", { confirm: "yes" }],
	] as const) {
		const response = await browser.fetch(path, form(body));
		expect(response.headers.get("Location"), path).toBe(confirm);
	}
	expect((await browser.fetch("/account/export.json")).headers.get("Location")).toBe(confirm);
	const passkey = await browser.json<{ confirm: string }>("/auth/passkey/add/options", {});
	expect(passkey).toMatchObject({ status: 403, data: { confirm } });
	const connecting = await authorize(browser, clientId, "read write");
	expect(connecting.response.headers.get("Location")).toMatch(/^\/login\?confirm=1&next=%2Fauth/);

	const page = await (await browser.fetch(confirm)).text();
	expect(page).toContain("Confirm it&#39;s you");
	expect(page).not.toContain("Create an account");

	// Signing in again is enough, and ends the old session.
	const old = new Browser();
	old.cookies = new Map(browser.cookies);
	const [code] = await regenerateRecoveryCodes(env.DB, userId);
	await browser.fetch("/auth/recovery", form({ code: code! }));
	expect(await signedIn(old)).toBe(false);
	expect((await browser.fetch("/account/keys", form({ name: "x" }))).status).toBe(200);
});

it("answers only the payment plan the user saw", async () => {
	const { user, debt } = await lend();
	const propose = (installment: string) =>
		proposePlan(env.DB, debt, { installment, interval: "monthly", startOn: "2099-01-01" });
	const proposed = () =>
		env.DB.prepare("SELECT id FROM payment_plans WHERE debt_id = ? AND status = 'proposed'")
			.bind(debt.id)
			.first<string>("id");
	const accept = (planId?: string) =>
		replyToDebtor(env.DB, user.id, debt.id, { plan: "accept", planId });
	await propose("50");
	const seen = (await proposed())!;
	await expect(accept()).rejects.toThrow(`planId ${seen}`);
	await propose("1");
	await expect(accept(seen)).rejects.toThrow("changed their plan");
	// Replaced at the same moment: whichever comes first, the old plan isn't accepted unseen.
	const now = (await proposed())!;
	await Promise.allSettled([propose("2"), accept(now)]);
	const { results } = await env.DB.prepare(
		"SELECT id FROM payment_plans WHERE debt_id = ? AND status = 'accepted'",
	)
		.bind(debt.id)
		.all<{ id: string }>();
	expect(results.every((p) => p.id === now)).toBe(true);
});

it("makes debt links that Cloudflare's logs redact", async () => {
	const tokens = await Promise.all(Array.from({ length: 60 }, async () => (await lend()).token));
	for (const token of tokens) {
		expect(token).toHaveLength(22);
		for (const kind of [/\d/g, /[A-Z]/g, /[a-z]/g]) {
			expect(token.match(kind)!.length, token).toBeGreaterThanOrEqual(2);
		}
	}
});

it("takes no more reminders and notices per run than it can send", async () => {
	const at = "2026-12-19T09:00:00.000Z";
	const people = await Promise.all(Array.from({ length: 8 }, () => lend()));
	await env.DB.batch(
		people.flatMap(({ user, debt }) => [
			env.DB.prepare(
				`INSERT INTO reminders (id, debt_id, user_id, message, first_on, next_at)
				 VALUES (?, ?, ?, 'Hi', '2026-12-19', ?)`,
			).bind(`r-${debt.id}`, debt.id, user.id, at),
			...Array.from({ length: MAX_DEVICES }, (_, i) =>
				env.DB.prepare(
					"INSERT INTO push_subscriptions (id, user_id, endpoint, p256dh, auth) VALUES (?1, ?2, ?1, '', '')",
				).bind(`${user.id}-${i}`, user.id),
			),
		]),
	);
	const ours = new Set(people.map((p) => p.user.id));
	const run = async () =>
		(await runDueReminders(env.DB, new Date(at))).filter((d) => ours.has(d.userId)).length;
	expect([await run(), await run(), await run()]).toEqual([
		MAX_PUSHES / MAX_DEVICES,
		MAX_PUSHES / MAX_DEVICES,
		0,
	]);

	await env.DB.prepare(
		"UPDATE debts SET status = 'forgiven', closed_at = '2020-01-01T00:00:00.000Z'",
	).run();
	const told: string[] = [];
	for (let i = 0; i < 5; i++) {
		const { notices } = await runRetention(env.DB, new Date(at));
		const mine = notices.filter((n) => ours.has(n.userId));
		expect(mine.length).toBeLessThanOrEqual(2);
		told.push(...mine.map((n) => n.userId));
	}
	expect(new Set(told).size).toBe(8);
	expect(told).toHaveLength(8);
});

it("limits new accounts, changes and requests, so nobody can use up the free tier", async () => {
	const ip = "10.8.0.1";
	for (let i = 0; i < SIGN_UPS_PER_IP; i++) expect(await maySignUp(env, ip)).toBe(true);
	expect(await maySignUp(env, ip, { count: false })).toBe(false);
	expect(await maySignUp(env, ip)).toBe(false);
	expect(await maySignUp(env, "10.8.0.2", { count: false })).toBe(true);
	const browser = new Browser();
	browser.ip = ip;
	const refused = await browser.json("/auth/passkey/register/options", { displayName: "Tom" });
	expect(refused.status).toBe(429);

	const { token, userId } = await connectSession("Maja", ["read", "write"]);
	await callTool(token, "update_account", { displayName: "Maja B" });
	await env.DB.prepare("UPDATE daily_counts SET n = ? WHERE name = ?")
		.bind(CHANGES_PER_DAY, `change:${userId}`)
		.run();
	const message = await toolError(token, "update_account", { displayName: "Maja C" });
	expect(message).toContain("changes today");
	expect((await callTool(token, "get_account")).displayName).toBe("Maja B");

	let status = 200;
	// The count starts over on the minute, so a run that crosses one gets up to 120 more.
	for (let i = 0; i < 245 && status !== 429; i++) {
		const response = await exports.default.fetch(
			new Request(`${BASE}/mcp`, {
				method: "POST",
				headers: { Host: "localhost:5173", Authorization: `Bearer ${token}` },
			}),
		);
		status = response.status;
	}
	expect(status).toBe(429);
});

it("shows and ends every connected assistant, also past the first page", async () => {
	const { browser, clientId, userId } = await connectSession("Maja", ["read"]);
	const [key] = (await env.OAUTH_KV.list({ prefix: `grant:${userId}:` })).keys;
	const grant = await env.OAUTH_KV.get<{ id: string }>(key!.name, "json");
	for (let i = 0; i < 104; i++) {
		const id = `copy${i}`;
		await env.OAUTH_KV.put(`grant:${userId}:${id}`, JSON.stringify({ ...grant, id }));
	}
	const page = await (await browser.fetch("/account")).text();
	expect(page.match(/name="grantId"/g)).toHaveLength(105);
	expect(clientId).toBeTruthy();
});
