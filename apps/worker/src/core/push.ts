/**
 * Web Push, with no library and no cost: VAPID (RFC 8292) proves the message
 * comes from us, and the payload is encrypted for the browser (RFC 8291,
 * aes128gcm). Push services (Google, Apple, Mozilla) deliver it for free.
 */
import { base64url, fromBase64url, randomId } from "../crypto.ts";

export interface PushSubscriptionRow {
	id: string;
	user_id: string;
	endpoint: string;
	p256dh: string;
	auth: string;
	created_at: string;
}

/** What the service worker shows (public/sw.js). */
export interface PushMessage {
	title: string;
	body: string;
	/** Opened when the notification is tapped. */
	url?: string;
	/** Notifications with the same tag replace each other. */
	tag?: string;
}

/** Browsers' push services. Anything else would let an account point our requests at any server. */
const PUSH_HOSTS = [
	/^(fcm|android)\.googleapis\.com$/,
	/^[\w-]+\.google\.com$/,
	/\.push\.services\.mozilla\.com$/,
	/\.push\.apple\.com$/,
	/\.notify\.windows\.com$/,
];
/** A new device beyond this replaces the one added longest ago. */
export const MAX_DEVICES = 5;
const TIMEOUT_MS = 10_000;

const encoder = new TextEncoder();

function concat(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
	const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
	let offset = 0;
	for (const part of parts) {
		out.set(part, offset);
		offset += part.length;
	}
	return out;
}

async function hmac(key: Uint8Array, data: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
	const k = await crypto.subtle.importKey(
		"raw",
		key as Uint8Array<ArrayBuffer>,
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign"],
	);
	return new Uint8Array(await crypto.subtle.sign("HMAC", k, data as Uint8Array<ArrayBuffer>));
}

/** HKDF with SHA-256 for outputs up to 32 bytes: one HMAC to extract, one to expand. */
async function hkdf(salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, length: number) {
	const prk = await hmac(salt, ikm);
	return (await hmac(prk, concat(info, new Uint8Array([1])))).slice(0, length);
}

// ---------------------------------------------------------------------------
// VAPID keys
// ---------------------------------------------------------------------------

/** The application server's public key, as browsers want it (base64url, uncompressed point). */
export function vapidPublicKey(privateJwk: string): string {
	const jwk = JSON.parse(privateJwk) as JsonWebKey;
	return base64url(concat(new Uint8Array([4]), fromBase64url(jwk.x!), fromBase64url(jwk.y!)));
}

/** A signed VAPID JWT for one push service origin, valid for 12 hours. */
async function vapidAuthorization(privateJwk: string, endpoint: string, subject: string) {
	const jwk = JSON.parse(privateJwk) as JsonWebKey;
	const key = await crypto.subtle.importKey(
		"jwk",
		{ kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y, d: jwk.d },
		{ name: "ECDSA", namedCurve: "P-256" },
		false,
		["sign"],
	);
	const part = (value: unknown) => base64url(encoder.encode(JSON.stringify(value)));
	const unsigned = `${part({ typ: "JWT", alg: "ES256" })}.${part({
		aud: new URL(endpoint).origin,
		exp: Math.floor(Date.now() / 1000) + 12 * 60 * 60,
		sub: subject,
	})}`;
	// WebCrypto returns the raw r||s signature that ES256 JWTs use.
	const signature = await crypto.subtle.sign(
		{ name: "ECDSA", hash: "SHA-256" },
		key,
		encoder.encode(unsigned),
	);
	return `vapid t=${unsigned}.${base64url(new Uint8Array(signature))}, k=${vapidPublicKey(privateJwk)}`;
}

// ---------------------------------------------------------------------------
// Payload encryption (RFC 8291)
// ---------------------------------------------------------------------------

/** Encrypts `plaintext` for one browser subscription. Returns the aes128gcm body. */
export async function encryptPayload(
	subscription: { p256dh: string; auth: string },
	plaintext: Uint8Array,
): Promise<Uint8Array<ArrayBuffer>> {
	const uaPublic = fromBase64url(subscription.p256dh);
	const authSecret = fromBase64url(subscription.auth);
	const local = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, [
		"deriveBits",
	])) as CryptoKeyPair;
	const asPublic = new Uint8Array(
		(await crypto.subtle.exportKey("raw", local.publicKey)) as ArrayBuffer,
	);
	const uaKey = await crypto.subtle.importKey(
		"raw",
		uaPublic,
		{ name: "ECDH", namedCurve: "P-256" },
		false,
		[],
	);
	const shared = new Uint8Array(
		await crypto.subtle.deriveBits(
			// Workers' types spell this "$public"; the runtime takes the standard "public".
			{ name: "ECDH", public: uaKey } as unknown as SubtleCryptoDeriveKeyAlgorithm,
			local.privateKey,
			256,
		),
	);
	const ikm = await hkdf(
		authSecret,
		shared,
		concat(encoder.encode("WebPush: info\0"), uaPublic, asPublic),
		32,
	);
	const salt = crypto.getRandomValues(new Uint8Array(16));
	const cek = await hkdf(salt, ikm, encoder.encode("Content-Encoding: aes128gcm\0"), 16);
	const nonce = await hkdf(salt, ikm, encoder.encode("Content-Encoding: nonce\0"), 12);
	const key = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
	// One record: the plaintext, then the 0x02 "last record" delimiter.
	const sealed = new Uint8Array(
		await crypto.subtle.encrypt(
			{ name: "AES-GCM", iv: nonce },
			key,
			concat(plaintext, new Uint8Array([2])),
		),
	);
	const header = new Uint8Array(16 + 4 + 1 + asPublic.length);
	header.set(salt, 0);
	new DataView(header.buffer).setUint32(16, 4096);
	header[20] = asPublic.length;
	header.set(asPublic, 21);
	return concat(header, sealed);
}

// ---------------------------------------------------------------------------
// Sending
// ---------------------------------------------------------------------------

export interface PushConfig {
	/** VAPID_PRIVATE_JWK */
	privateJwk: string;
	/** Who push services can contact about our traffic (VAPID "sub"). */
	subject: string;
	/** For tests: replaces the network. */
	fetch?: typeof fetch;
}

/** Sends one notification to every browser the user enabled. Never throws; see notifyUsers. */
export function notifyUser(
	db: D1Database,
	config: PushConfig,
	userId: string,
	message: PushMessage,
): Promise<number> {
	return notifyUsers(db, config, [{ userId, message }]);
}

/**
 * Sends notifications to every browser their users enabled, and returns how
 * many arrived. Subscriptions the push service says are gone (404, 410) are
 * deleted. Takes two queries however many there are. Never throws: a failed
 * push must not break the action that caused it.
 */
export async function notifyUsers(
	db: D1Database,
	config: PushConfig,
	items: { userId: string; message: PushMessage }[],
): Promise<number> {
	if (!items.length) return 0;
	const { results } = await db
		.prepare("SELECT * FROM push_subscriptions WHERE user_id IN (SELECT value FROM json_each(?))")
		.bind(JSON.stringify([...new Set(items.map((item) => item.userId))]))
		.all<PushSubscriptionRow>();
	const gone = new Set<string>();
	let delivered = 0;
	const send = async (subscription: PushSubscriptionRow, message: PushMessage) => {
		try {
			const response = await (config.fetch ?? fetch)(subscription.endpoint, {
				method: "POST",
				redirect: "manual",
				signal: AbortSignal.timeout(TIMEOUT_MS),
				headers: {
					Authorization: await vapidAuthorization(
						config.privateJwk,
						subscription.endpoint,
						config.subject,
					),
					"Content-Encoding": "aes128gcm",
					"Content-Type": "application/octet-stream",
					TTL: String(60 * 60 * 24),
					Urgency: "normal",
				},
				body: await encryptPayload(subscription, encoder.encode(JSON.stringify(message))),
			});
			if (response.status === 404 || response.status === 410) gone.add(subscription.id);
			else if (response.ok) delivered++;
			else console.warn("push failed", response.status, new URL(subscription.endpoint).host);
		} catch (error) {
			console.warn("push error", String(error));
		}
	};
	await Promise.all(
		items.flatMap(({ userId, message }) =>
			results.filter((s) => s.user_id === userId).map((s) => send(s, message)),
		),
	);
	if (gone.size) {
		await db
			.prepare("DELETE FROM push_subscriptions WHERE id IN (SELECT value FROM json_each(?))")
			.bind(JSON.stringify([...gone]))
			.run();
	}
	return delivered;
}

/** Saves a browser's subscription (from PushManager.subscribe) for the user. */
export async function saveSubscription(
	db: D1Database,
	userId: string,
	input: { endpoint: string; keys: { p256dh: string; auth: string } },
): Promise<void> {
	const endpoint = new URL(input.endpoint);
	const known = PUSH_HOSTS.some((host) => host.test(endpoint.hostname));
	if (endpoint.protocol !== "https:" || endpoint.port || !known) {
		throw new Error("Not a browser's push service");
	}
	if (
		fromBase64url(input.keys.p256dh).length !== 65 ||
		fromBase64url(input.keys.auth).length < 16
	) {
		throw new Error("Invalid subscription keys");
	}
	await db.batch([
		db
			.prepare(
				`INSERT INTO push_subscriptions (id, user_id, endpoint, p256dh, auth) VALUES (?, ?, ?, ?, ?)
				 ON CONFLICT (endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth`,
			)
			.bind(randomId(), userId, endpoint.toString(), input.keys.p256dh, input.keys.auth),
		db
			.prepare(
				`DELETE FROM push_subscriptions WHERE user_id = ?1 AND endpoint <> ?2 AND id NOT IN (
				   SELECT id FROM push_subscriptions WHERE user_id = ?1 AND endpoint <> ?2
				   ORDER BY created_at DESC, rowid DESC LIMIT ${MAX_DEVICES - 1})`,
			)
			.bind(userId, endpoint.toString()),
	]);
}

export async function removeSubscription(db: D1Database, userId: string, endpoint: string) {
	await db
		.prepare("DELETE FROM push_subscriptions WHERE user_id = ? AND endpoint = ?")
		.bind(userId, endpoint)
		.run();
}

export async function countSubscriptions(db: D1Database, userId: string): Promise<number> {
	const row = await db
		.prepare("SELECT COUNT(*) AS n FROM push_subscriptions WHERE user_id = ?")
		.bind(userId)
		.first<{ n: number }>();
	return row?.n ?? 0;
}

/** Push settings from the Worker's environment. */
export function pushConfig(env: Pick<Env, "VAPID_PRIVATE_JWK" | "SUPPORT_EMAIL">): PushConfig {
	return { privateJwk: env.VAPID_PRIVATE_JWK, subject: `mailto:${env.SUPPORT_EMAIL}` };
}
