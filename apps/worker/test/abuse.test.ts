import { env } from "cloudflare:workers";
import { afterEach, beforeAll, expect, it, vi } from "vite-plus/test";
import { base64url } from "../src/crypto.ts";
import { listReportedAccounts, reviewReport, setBlocked } from "../src/core/abuse.ts";
import { createDebt, getDebt } from "../src/core/debts.ts";
import { replyToDebtor, reportAbuse } from "../src/core/thread.ts";
import { saveSubscription } from "../src/core/push.ts";
import { createUser, updateUser } from "../src/db/users.ts";
import { Browser, callTool, connect } from "./helpers.ts";

const links = { baseUrl: "http://localhost:5173", key: env.LINK_KEY };

async function setUp() {
	const { id } = await createUser(env.DB, "Maja");
	const user = (await updateUser(env.DB, id, { home_currency: "EUR", timezone: "UTC" }))!;
	let n = 0;
	const lend = async (direction: "owed_to_me" | "owed_by_me" = "owed_to_me") =>
		(
			await createDebt(
				env.DB,
				user,
				{ direction, counterpartyName: `Person ${++n}`, amount: String(n), note: `Loan ${n}` },
				links,
			)
		).debt;
	const account = async () =>
		(await listReportedAccounts(env.DB)).find((a) => a.userId === user.id);
	return { user, lend, account };
}

it("queues a report with what the operator needs to judge it", async () => {
	const t = await setUp();
	const debt = await t.lend();
	await replyToDebtor(env.DB, t.user.id, debt.id, { message: "Pay up or else" });
	await reportAbuse(env.DB, debt, "Threatening");
	const account = (await t.account())!;
	expect(account).toMatchObject({ name: "Maja", waiting: 1, blockedAt: null });
	expect(account.debts[0]).toMatchObject({
		note: "Loan 1",
		reports: [{ reason: "Threatening" }],
		written: [{ kind: "Message", text: "Pay up or else" }],
	});
});

it("stops new debt pages while three debts wait for review", async () => {
	const t = await setUp();
	const debts = [await t.lend(), await t.lend(), await t.lend()];
	// The same debt reported again and again counts once.
	for (let i = 0; i < 3; i++) await reportAbuse(env.DB, debts[0]!, "Rude");
	await reportAbuse(env.DB, debts[1]!, "Rude");
	await t.lend();
	await reportAbuse(env.DB, debts[2]!, "Rude");
	await expect(t.lend()).rejects.toThrow("reviewing the reports");
	// Money the user owes has no page, so it can still be recorded.
	await t.lend("owed_by_me");

	const { abuse_reported_at } = await getDebt(env.DB, t.user.id, debts[0]!.id);
	await reviewReport(env.DB, debts[0]!.id, abuse_reported_at!, "uphold");
	await t.lend();

	await setBlocked(env.DB, t.user.id, true);
	await expect(t.lend()).rejects.toThrow("can't record new debts");
	await setBlocked(env.DB, t.user.id, false);
	await t.lend();
});

it("resumes or keeps reminders paused, and a new report starts over", async () => {
	const t = await setUp();
	const debt = await t.lend();
	const now = () => getDebt(env.DB, t.user.id, debt.id);
	await reportAbuse(env.DB, debt, "First");
	const first = (await now()).abuse_reported_at!;
	await reviewReport(env.DB, debt.id, first, "uphold");
	expect((await now()).abuse_reported_at).toBe(first);
	expect((await t.account())!.waiting).toBe(0);
	await expect(reviewReport(env.DB, debt.id, first, "dismiss")).rejects.toThrow("already reviewed");

	await new Promise((resolve) => setTimeout(resolve, 5));
	await reportAbuse(env.DB, debt, "Second");
	expect((await t.account())!.waiting).toBe(1);
	// A decision about the first report doesn't settle one the operator hasn't read.
	await expect(reviewReport(env.DB, debt.id, first, "dismiss")).rejects.toThrow("new one");
	await reviewReport(env.DB, debt.id, (await now()).abuse_reported_at!, "dismiss");
	expect((await now()).abuse_reported_at).toBeNull();
	expect(await t.account()).toBeUndefined();
});

it("alerts the operator's devices, without saying who or what", async () => {
	await createUser(env.DB, "Operator", env.OPERATOR_USER_ID);
	const pair = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, [
		"deriveBits",
	])) as CryptoKeyPair;
	const p256dh = base64url(
		new Uint8Array((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer),
	);
	await saveSubscription(env.DB, env.OPERATOR_USER_ID, {
		endpoint: "https://fcm.googleapis.com/fcm/send/operator",
		keys: { p256dh, auth: base64url(crypto.getRandomValues(new Uint8Array(16))) },
	});
	const t = await setUp();
	const { access } = await createDebt(
		env.DB,
		t.user,
		{ direction: "owed_to_me", counterpartyName: "Tom", amount: "5" },
		links,
	);
	const path = new URL(access!.url).pathname;
	const post = (body: Record<string, string>) => ({
		method: "POST",
		body: new URLSearchParams(body),
	});
	const browser = new Browser();
	await browser.fetch(`${path}/code`, post({ code: access!.code }));

	const pushed: string[] = [];
	vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
		pushed.push(new Request(input).url);
		return new Response(null, { status: 201 });
	});
	await browser.fetch(`${path}/message`, post({ message: "Hi" }));
	await browser.fetch(`${path}/abuse`, post({ reason: "Rude" }));
	await vi.waitFor(() => expect(pushed).toEqual(["https://fcm.googleapis.com/fcm/send/operator"]));
});

// --- /admin behind Cloudflare Access ---------------------------------------

const RSA = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
let keys: CryptoKeyPair;

beforeAll(async () => {
	keys = (await crypto.subtle.generateKey(
		{ ...RSA, modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) },
		true,
		["sign", "verify"],
	)) as CryptoKeyPair;
});
afterEach(() => vi.restoreAllMocks());

/** Serves the test key where Access publishes its keys. */
async function mockAccessKeys() {
	const exported = await crypto.subtle.exportKey("jwk", keys.publicKey);
	const jwk = Object.assign(exported, { kid: "k1" });
	vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
		expect(new Request(input).url).toBe("https://test.cloudflareaccess.com/cdn-cgi/access/certs");
		return Response.json({ keys: [jwk] });
	});
}

async function accessToken(claims: Record<string, unknown> = {}, signer = keys.privateKey) {
	const part = (value: unknown) => base64url(new TextEncoder().encode(JSON.stringify(value)));
	const body = `${part({ alg: "RS256", kid: "k1" })}.${part({
		iss: "https://test.cloudflareaccess.com",
		aud: ["test-audience"],
		exp: Math.floor(Date.now() / 1000) + 60,
		email: "operator@example.com",
		...claims,
	})}`;
	const signature = await crypto.subtle.sign(RSA, signer, new TextEncoder().encode(body));
	return `${body}.${base64url(new Uint8Array(signature))}`;
}

const as = (token: string, init: RequestInit = {}) => ({
	...init,
	headers: { "Cf-Access-Jwt-Assertion": token },
});

it("hides /admin from anyone without a valid Access token", async () => {
	await mockAccessKeys();
	const browser = new Browser();
	const other = (await crypto.subtle.generateKey(
		{ ...RSA, modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) },
		true,
		["sign", "verify"],
	)) as CryptoKeyPair;
	expect((await browser.fetch("/admin")).status).toBe(404);
	for (const token of [
		"a.b.c",
		await accessToken({ aud: ["another-app"] }),
		await accessToken({ iss: "https://evil.cloudflareaccess.com" }),
		await accessToken({ exp: Math.floor(Date.now() / 1000) - 1 }),
		await accessToken({ email: undefined }),
		await accessToken({}, other.privateKey),
	]) {
		expect((await browser.fetch("/admin", as(token))).status).toBe(404);
		const block = { method: "POST", body: new URLSearchParams({ userId: "x", block: "yes" }) };
		expect((await browser.fetch("/admin/block", as(token, block))).status).toBe(404);
	}
	expect((await browser.fetch("/admin", as(await accessToken()))).status).toBe(200);
});

it("lets the operator review a report, and tells the user in the briefing", async () => {
	const token = await connect("Maja", ["read", "write"]);
	await callTool(token, "update_account", {
		homeCurrency: "EUR",
		timezone: "Europe/Dublin",
	});
	const created = await callTool(token, "create_debt", {
		direction: "owed_to_me",
		counterpartyName: "Tom",
		amount: "200",
	});
	await reportAbuse(
		env.DB,
		(await env.DB.prepare("SELECT *, 0 AS paid_minor FROM debts WHERE id = ?")
			.bind(created.debt.id)
			.first())!,
		"<b>Rude</b>",
	);
	// The user learns that there was a report, but not what it says.
	const reported = await callTool(token, "get_briefing");
	expect(reported.news.map((n: { type: string }) => n.type)).toEqual(["abuse_report"]);
	const detail = await callTool(token, "get_debt", { debtId: created.debt.id });
	expect(detail.timeline.map((e: { type: string }) => e.type)).toContain("abuse_report");
	expect(JSON.stringify([reported, detail])).not.toContain("Rude");

	await mockAccessKeys();
	const browser = new Browser();
	const operator = await accessToken();
	const html = await (await browser.fetch("/admin", as(operator))).text();
	expect(html).toContain("operator@example.com");
	expect(html).toContain("&lt;b&gt;Rude&lt;/b&gt;");
	// How much Indebtio is used, as totals only.
	expect(html).toMatch(/Debts recorded<\/dt><dd>[1-9]\d* /);
	const reportedAt = (await env.DB.prepare("SELECT abuse_reported_at AS at FROM debts WHERE id = ?")
		.bind(created.debt.id)
		.first<{ at: string }>())!.at;
	const body = new URLSearchParams({ debtId: created.debt.id, reportedAt, decision: "uphold" });
	const review = () => browser.fetch("/admin/review", as(operator, { method: "POST", body }));
	expect((await review()).status).toBe(303);
	expect((await review()).status).toBe(409);
	vi.restoreAllMocks();

	const briefing = await callTool(token, "get_briefing");
	expect(briefing.news.map((n: { type: string }) => n.type)).toEqual(["abuse_reviewed"]);
	expect(briefing.nextSteps.join(" ")).toContain("stay paused");
});
