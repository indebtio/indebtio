const encoder = new TextEncoder();

export function base64url(bytes: Uint8Array): string {
	let binary = "";
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

export function fromBase64url(value: string): Uint8Array<ArrayBuffer> {
	const padded = value.replaceAll("-", "+").replaceAll("_", "/");
	const binary = atob(padded + "=".repeat((4 - (padded.length % 4)) % 4));
	return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

/** A random, URL-safe identifier with `bytes` bytes of entropy (default 16 = 128 bits). */
export function randomId(bytes = 16): string {
	return base64url(crypto.getRandomValues(new Uint8Array(bytes)));
}

export async function sha256Hex(value: string): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", encoder.encode(value));
	return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function hmacKey(secret: string): Promise<CryptoKey> {
	return crypto.subtle.importKey(
		"raw",
		encoder.encode(secret),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign", "verify"],
	);
}

/**
 * Signs a JSON payload with an expiry: `<payload>.<signature>`, both base64url.
 * Used for the session cookie and short-lived flow cookies (passkey challenges,
 * Google sign-in state), so none of them need server-side storage.
 */
export async function signToken(
	secret: string,
	purpose: string,
	data: unknown,
	ttlSeconds: number,
): Promise<string> {
	const payload = base64url(
		encoder.encode(
			JSON.stringify({ p: purpose, d: data, e: Math.floor(Date.now() / 1000) + ttlSeconds }),
		),
	);
	const signature = await crypto.subtle.sign(
		"HMAC",
		await hmacKey(secret),
		encoder.encode(payload),
	);
	return `${payload}.${base64url(new Uint8Array(signature))}`;
}

/** Returns the signed data, or null if the token is malformed, forged, expired or for another purpose. */
export async function verifyToken<T>(
	secret: string,
	purpose: string,
	token: string | undefined,
): Promise<T | null> {
	if (!token) return null;
	const [payload, signature, extra] = token.split(".");
	if (!payload || !signature || extra !== undefined) return null;
	let valid = false;
	try {
		valid = await crypto.subtle.verify(
			"HMAC",
			await hmacKey(secret),
			fromBase64url(signature),
			encoder.encode(payload),
		);
	} catch {
		return null;
	}
	if (!valid) return null;
	try {
		const parsed = JSON.parse(new TextDecoder().decode(fromBase64url(payload))) as {
			p: string;
			d: T;
			e: number;
		};
		if (parsed.p !== purpose || parsed.e < Date.now() / 1000) return null;
		return parsed.d;
	} catch {
		return null;
	}
}
