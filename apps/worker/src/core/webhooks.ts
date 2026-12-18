/**
 * Webhooks: a signed POST to the user's own address when the other person does
 * something or a reminder is due. Database triggers queue them
 * (migrations/0011_webhooks.sql); they're sent right away when possible, and
 * the cron job retries. The message only says which debt: names and amounts
 * stay behind the API key.
 */
import { base64url, fromBase64url, randomId } from "../crypto.ts";
import { DomainError, notFound } from "./errors.ts";

export const WEBHOOK_EVENTS = [
	"payment.reported",
	"plan.proposed",
	"debt.acknowledged",
	"debt.disputed",
	"message.created",
	"reminder.due",
] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];

const MAX_WEBHOOKS = 5;
/** Minutes to wait after each failed attempt. After the last one, it's given up. */
const RETRY_MINUTES = [15, 60, 6 * 60, 24 * 60];
/** Sent per run: a request or cron run on the free tier can make 50 calls in all. */
const PER_RUN = 15;
const TIMEOUT_MS = 10_000;
const KEEP_DAYS = 7;

const encoder = new TextEncoder();

async function hmac(key: Uint8Array<ArrayBuffer>, text: string): Promise<Uint8Array> {
	const imported = await crypto.subtle.importKey(
		"raw",
		key,
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign"],
	);
	return new Uint8Array(await crypto.subtle.sign("HMAC", imported, encoder.encode(text)));
}

/** Derived from LINK_KEY, so it isn't stored anywhere. Rotating LINK_KEY changes it. */
async function secretFor(linkKey: string, webhookId: string): Promise<string> {
	return `whsec_${base64url(await hmac(fromBase64url(linkKey), `webhook:${webhookId}`))}`;
}

function checkUrl(value: string): string {
	let url: URL;
	try {
		url = new URL(value);
	} catch {
		throw new DomainError("That isn't a valid address.");
	}
	if (url.protocol !== "https:" || url.username || url.password) {
		throw new DomainError("The address must start with https:// and not contain a password.");
	}
	return url.toString();
}

export async function createWebhook(
	db: D1Database,
	linkKey: string,
	userId: string,
	input: { url: string; events?: WebhookEvent[] },
) {
	const id = randomId();
	const url = checkUrl(input.url);
	const events = [...new Set(input.events ?? WEBHOOK_EVENTS)];
	const { meta } = await db
		.prepare(
			`INSERT INTO webhooks (id, user_id, url, events)
			 SELECT ?1, ?2, ?3, ?4 WHERE (SELECT COUNT(*) FROM webhooks WHERE user_id = ?2) < ${MAX_WEBHOOKS}`,
		)
		.bind(id, userId, url, JSON.stringify(events))
		.run();
	if (!meta.changes) throw new DomainError(`You can have ${MAX_WEBHOOKS} webhooks.`);
	return { id, url, events, secret: await secretFor(linkKey, id) };
}

export async function listWebhooks(db: D1Database, userId: string) {
	const { results } = await db
		.prepare(
			`SELECT w.id, w.url, w.events, w.created_at,
			   (SELECT COUNT(*) FROM webhook_deliveries WHERE webhook_id = w.id AND status = 'failed') AS failed,
			   (SELECT last_result FROM webhook_deliveries WHERE webhook_id = w.id AND attempts > 0
			    ORDER BY created_at DESC LIMIT 1) AS last_result
			 FROM webhooks w WHERE w.user_id = ? ORDER BY w.created_at`,
		)
		.bind(userId)
		.all<{
			id: string;
			url: string;
			events: string;
			created_at: string;
			failed: number;
			last_result: string | null;
		}>();
	return results.map((w) => ({
		id: w.id,
		url: w.url,
		events: JSON.parse(w.events) as WebhookEvent[],
		createdAt: w.created_at,
		/** In the last week. */
		failedDeliveries: w.failed,
		lastResult: w.last_result,
	}));
}

export async function deleteWebhook(db: D1Database, userId: string, id: string): Promise<void> {
	const { meta } = await db
		.prepare("DELETE FROM webhooks WHERE id = ? AND user_id = ?")
		.bind(id, userId)
		.run();
	if (!meta.changes) throw notFound("webhook");
}

/** `Indebtio-Signature: t=<seconds>,v1=<hex HMAC-SHA256 of "<t>.<body>">`. */
async function sign(secret: string, seconds: number, body: string): Promise<string> {
	const key = encoder.encode(secret);
	const mac = await hmac(key, `${seconds}.${body}`);
	return `t=${seconds},v1=${[...mac].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

interface Delivery {
	id: string;
	webhook_id: string;
	event: string;
	debt_id: string;
	nudge_id: string | null;
	created_at: string;
	attempts: number;
	url: string;
}

/** Sends what's waiting, for one user or for everyone. Returns how many arrived. */
export async function deliverWebhooks(
	db: D1Database,
	linkKey: string,
	{
		userId,
		now = new Date(),
		post = fetch,
	}: { userId?: string; now?: Date; post?: typeof fetch } = {},
): Promise<number> {
	const after = (minutes: number) => new Date(now.getTime() + minutes * 60_000).toISOString();
	// Claiming moves next_at, so two runs at the same time don't both send it.
	const { results } = await db
		.prepare(
			`UPDATE webhook_deliveries SET attempts = attempts + 1, next_at = ?1 WHERE id IN (
			   SELECT q.id FROM webhook_deliveries q JOIN webhooks w ON w.id = q.webhook_id
			   WHERE q.status = 'pending' AND q.next_at <= ?2 AND (?3 IS NULL OR w.user_id = ?3)
			   ORDER BY q.next_at LIMIT ${PER_RUN})
			 RETURNING *, (SELECT url FROM webhooks WHERE id = webhook_id) AS url`,
		)
		.bind(after(RETRY_MINUTES[0]!), now.toISOString(), userId ?? null)
		.all<Delivery>();
	if (!results.length) return 0;
	const outcomes = await Promise.all(
		results.map(async (d) => {
			const body = JSON.stringify({
				id: d.id,
				type: d.event,
				createdAt: d.created_at,
				data: { debtId: d.debt_id, ...(d.nudge_id ? { nudgeId: d.nudge_id } : {}) },
			});
			try {
				const seconds = Math.floor(now.getTime() / 1000);
				const response = await post(d.url, {
					method: "POST",
					redirect: "manual",
					signal: AbortSignal.timeout(TIMEOUT_MS),
					headers: {
						"Content-Type": "application/json",
						"User-Agent": "Indebtio-Webhooks/1",
						"Indebtio-Signature": await sign(await secretFor(linkKey, d.webhook_id), seconds, body),
					},
					body,
				});
				await response.body?.cancel();
				return { d, ok: response.ok, result: `HTTP ${response.status}` };
			} catch {
				return { d, ok: false, result: "No answer" };
			}
		}),
	);
	await db.batch(
		outcomes.map(({ d, ok, result }) => {
			const wait = RETRY_MINUTES[d.attempts - 1];
			const status = ok ? "delivered" : wait ? "pending" : "failed";
			return db
				.prepare(
					"UPDATE webhook_deliveries SET status = ?, next_at = ?, last_result = ? WHERE id = ?",
				)
				.bind(status, after(wait ?? 0), result, d.id);
		}),
	);
	return outcomes.filter((o) => o.ok).length;
}

/** The cron job's part: retries, and forgets deliveries older than a week. */
export async function runWebhooks(db: D1Database, linkKey: string, now = new Date()) {
	await db
		.prepare("DELETE FROM webhook_deliveries WHERE created_at < ?")
		.bind(new Date(now.getTime() - KEEP_DAYS * 86_400_000).toISOString())
		.run();
	return deliverWebhooks(db, linkKey, { now });
}
