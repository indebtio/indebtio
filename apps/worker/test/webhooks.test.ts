import { env, exports } from "cloudflare:workers";
import { expect, it } from "vite-plus/test";
import { results } from "../src/api/schemas.ts";
import { createDebt } from "../src/core/debts.ts";
import { debtorMessage } from "../src/core/thread.ts";
import {
	createWebhook,
	deliverWebhooks,
	listWebhooks,
	runWebhooks,
	type WebhookEvent,
} from "../src/core/webhooks.ts";
import { createApiKey } from "../src/db/api-keys.ts";
import { createUser, updateUser } from "../src/db/users.ts";

const links = { baseUrl: "http://localhost:5173", key: env.LINK_KEY };
const later = (minutes: number) => new Date(Date.now() + minutes * 60_000);

async function setUp(events?: WebhookEvent[]) {
	const { id } = await createUser(env.DB, "Maja");
	const user = (await updateUser(env.DB, id, { home_currency: "EUR", timezone: "UTC" }))!;
	const { debt } = await createDebt(
		env.DB,
		user,
		{ direction: "owed_to_me", counterpartyName: "Tom", amount: "20" },
		links,
	);
	const hook = await createWebhook(env.DB, env.LINK_KEY, id, {
		url: "https://hooks.example/indebtio",
		events,
	});
	const sent: { url: string; body: string; signature: string }[] = [];
	const answer = { status: 200 };
	const post = (async (url: string, init: RequestInit) => {
		const signature = new Headers(init.headers).get("Indebtio-Signature")!;
		sent.push({ url, body: init.body as string, signature });
		return new Response(null, { status: answer.status });
	}) as unknown as typeof fetch;
	const deliver = (now = later(1)) =>
		deliverWebhooks(env.DB, env.LINK_KEY, { userId: id, now, post });
	const say = (text: string) => debtorMessage(env.DB, { ...debt, paid_minor: 0 }, text);
	return { id, debt, hook, sent, answer, deliver, say };
}

it("sends a signed event that only names the debt, once", async () => {
	const t = await setUp();
	await t.say("Paying on Friday");
	expect(await t.deliver()).toBe(1);
	expect(await t.deliver(later(60))).toBe(0);
	const { url, body, signature } = t.sent[0]!;
	expect(url).toBe("https://hooks.example/indebtio");
	expect(JSON.parse(body)).toMatchObject({ type: "message.created", data: { debtId: t.debt.id } });
	expect(body).not.toContain("Tom");
	expect(body).not.toContain("Friday");

	// Checked the way a receiver would.
	const [, seconds, mac] = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(signature)!;
	const encoder = new TextEncoder();
	const key = await crypto.subtle.importKey(
		"raw",
		encoder.encode(t.hook.secret),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["verify"],
	);
	const bytes = Uint8Array.from(mac!.match(/../g)!, (h) => Number.parseInt(h, 16));
	const signed = encoder.encode(`${seconds}.${body}`);
	expect(await crypto.subtle.verify("HMAC", key, bytes, signed)).toBe(true);
});

it("retries with longer waits, then gives up and says so", async () => {
	const t = await setUp();
	t.answer.status = 500;
	await t.say("Hello");
	await t.deliver(later(1));
	await t.deliver(later(5));
	expect(t.sent).toHaveLength(1);
	for (const minutes of [20, 100, 600, 3000]) await t.deliver(later(minutes));
	expect(t.sent).toHaveLength(5);
	await t.deliver(later(9000));
	expect(t.sent).toHaveLength(5);
	expect((await listWebhooks(env.DB, t.id))[0]).toMatchObject({
		failedDeliveries: 1,
		lastResult: "HTTP 500",
	});
	await runWebhooks(env.DB, env.LINK_KEY, later(8 * 24 * 60));
	expect((await listWebhooks(env.DB, t.id))[0]!.failedDeliveries).toBe(0);
});

it("sends only the chosen events, and never twice when two runs overlap", async () => {
	const t = await setUp(["reminder.due"]);
	await t.say("Hello");
	expect(await t.deliver()).toBe(0);
	await env.DB.batch([
		env.DB.prepare(
			`INSERT INTO reminders (id, debt_id, user_id, message, first_on, time_local)
			 VALUES (?1, ?2, ?3, 'Hi', '2026-12-01', '09:00')`,
		).bind(`r-${t.id}`, t.debt.id, t.id),
		env.DB.prepare(
			"INSERT INTO nudges (id, reminder_id, debt_id, due_at) VALUES (?1, ?2, ?3, '2026-12-01')",
		).bind(`n-${t.id}`, `r-${t.id}`, t.debt.id),
	]);
	const counts = await Promise.all([t.deliver(), t.deliver()]);
	expect(counts.sort((a, b) => a - b)).toEqual([0, 1]);
	expect(JSON.parse(t.sent[0]!.body).data.nudgeId).toBe(`n-${t.id}`);
});

it("is managed through the API, with a key that can write", async () => {
	const { id } = await createUser(env.DB, "Maja");
	const key = await createApiKey(env.DB, id, { name: "Script", canWrite: true });
	const reader = await createApiKey(env.DB, id, { name: "Reader", canWrite: false });
	const call = async (method: string, path: string, body?: unknown, as = key) => {
		const response = await exports.default.fetch(
			new Request(`http://localhost:5173/api/v1${path}`, {
				method,
				headers: { Authorization: `Bearer ${as}` },
				body: body ? JSON.stringify(body) : undefined,
			}),
		);
		return { status: response.status, body: (await response.json()) as any };
	};
	const url = "https://hooks.example/x";
	expect((await call("POST", "/webhooks", { url }, reader)).status).toBe(403);
	expect((await call("POST", "/webhooks", { url: "http://hooks.example" })).status).toBe(422);
	expect((await call("POST", "/webhooks", { url, events: ["nope"] })).status).toBe(400);
	const made = await call("POST", "/webhooks", { url });
	expect(made.status).toBe(201);
	expect(results.webhookCreated.parse(made.body)).toEqual(made.body);
	const listed = await call("GET", "/webhooks");
	expect(results.webhooks.parse(listed.body)).toEqual(listed.body);
	expect(JSON.stringify(listed.body)).not.toContain("whsec_");
	const path = `/webhooks/${made.body.webhook.id}`;
	expect((await call("DELETE", path)).status).toBe(200);
	expect((await call("DELETE", path)).status).toBe(404);
});
