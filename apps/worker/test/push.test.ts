import { env } from "cloudflare:workers";
import { expect, it } from "vite-plus/test";
import { base64url, fromBase64url } from "../src/crypto.ts";
import { createUser } from "../src/db/users.ts";
import { encryptPayload, notifyUser, saveSubscription, vapidPublicKey } from "../src/core/push.ts";

const enc = new TextEncoder();

async function hmac(key: Uint8Array, data: Uint8Array) {
	const k = await crypto.subtle.importKey(
		"raw",
		key as Uint8Array<ArrayBuffer>,
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign"],
	);
	return new Uint8Array(await crypto.subtle.sign("HMAC", k, data as Uint8Array<ArrayBuffer>));
}
const join = (...parts: Uint8Array[]) => {
	const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
	let i = 0;
	for (const p of parts) out.set(p, (i += p.length) - p.length);
	return out;
};

/** A browser's side of a push subscription: its keys, and decryption as in RFC 8291. */
async function browserKeys() {
	const pair = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, [
		"deriveBits",
	])) as CryptoKeyPair;
	const publicRaw = new Uint8Array(
		(await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer,
	);
	const auth = crypto.getRandomValues(new Uint8Array(16));
	return {
		subscription: { p256dh: base64url(publicRaw), auth: base64url(auth) },
		async decrypt(body: Uint8Array) {
			const salt = body.slice(0, 16);
			expect(new DataView(body.buffer, body.byteOffset).getUint32(16)).toBe(4096);
			const idLength = body[20]!;
			const serverPublic = body.slice(21, 21 + idLength);
			const serverKey = await crypto.subtle.importKey(
				"raw",
				serverPublic,
				{ name: "ECDH", namedCurve: "P-256" },
				false,
				[],
			);
			const shared = new Uint8Array(
				await crypto.subtle.deriveBits(
					{ name: "ECDH", public: serverKey } as unknown as SubtleCryptoDeriveKeyAlgorithm,
					pair.privateKey,
					256,
				),
			);
			const ikm = await hmac(
				await hmac(auth, shared),
				join(enc.encode("WebPush: info\0"), publicRaw, serverPublic, new Uint8Array([1])),
			);
			const prk = await hmac(salt, ikm);
			const cek = (
				await hmac(prk, join(enc.encode("Content-Encoding: aes128gcm\0"), new Uint8Array([1])))
			).slice(0, 16);
			const nonce = (
				await hmac(prk, join(enc.encode("Content-Encoding: nonce\0"), new Uint8Array([1])))
			).slice(0, 12);
			const key = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["decrypt"]);
			const plain = new Uint8Array(
				await crypto.subtle.decrypt({ name: "AES-GCM", iv: nonce }, key, body.slice(21 + idLength)),
			);
			expect(plain.at(-1)).toBe(2); // the last-record delimiter
			return new TextDecoder().decode(plain.slice(0, -1));
		},
	};
}

it("encrypts push payloads so only the browser can read them", async () => {
	const browser = await browserKeys();
	const body = await encryptPayload(browser.subscription, enc.encode('{"title":"Hi"}'));
	expect(await browser.decrypt(body)).toBe('{"title":"Hi"}');
});

it("signs VAPID tokens for the push service, and forgets subscriptions that are gone", async () => {
	const user = await createUser(env.DB, "Push");
	const browser = await browserKeys();
	await saveSubscription(env.DB, user.id, {
		endpoint: "https://fcm.googleapis.com/send/abc",
		keys: browser.subscription,
	});

	const sent: Request[] = [];
	let status = 201;
	const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		sent.push(new Request(input, init));
		return new Response(null, { status });
	}) as typeof fetch;
	const config = {
		privateJwk: env.VAPID_PRIVATE_JWK,
		subject: "mailto:conduct@indebt.io",
		fetch: fakeFetch,
	};

	expect(
		await notifyUser(env.DB, config, user.id, {
			title: "Time to nudge Tom",
			body: "About EUR 200.00",
		}),
	).toBe(1);
	const request = sent[0]!;
	expect(request.headers.get("Content-Encoding")).toBe("aes128gcm");
	expect(await browser.decrypt(new Uint8Array(await request.arrayBuffer()))).toContain(
		"Time to nudge Tom",
	);

	// The VAPID JWT is for the push service's origin and verifies with our public key.
	const [, jwt, k] = /^vapid t=([^,]+), k=(.+)$/.exec(request.headers.get("Authorization")!)!;
	expect(k).toBe(vapidPublicKey(env.VAPID_PRIVATE_JWK));
	const [header, claims, signature] = jwt!.split(".");
	expect(JSON.parse(new TextDecoder().decode(fromBase64url(claims!)))).toMatchObject({
		aud: "https://fcm.googleapis.com",
		sub: "mailto:conduct@indebt.io",
	});
	const publicKey = await crypto.subtle.importKey(
		"raw",
		fromBase64url(k!),
		{ name: "ECDSA", namedCurve: "P-256" },
		false,
		["verify"],
	);
	expect(
		await crypto.subtle.verify(
			{ name: "ECDSA", hash: "SHA-256" },
			publicKey,
			fromBase64url(signature!),
			enc.encode(`${header}.${claims}`),
		),
	).toBe(true);

	// 410 Gone: the browser unsubscribed, so the subscription is deleted.
	status = 410;
	expect(await notifyUser(env.DB, config, user.id, { title: "x", body: "y" })).toBe(0);
	const left = await env.DB.prepare(
		"SELECT COUNT(*) AS n FROM push_subscriptions WHERE user_id = ?",
	)
		.bind(user.id)
		.first<{ n: number }>();
	expect(left!.n).toBe(0);
});
