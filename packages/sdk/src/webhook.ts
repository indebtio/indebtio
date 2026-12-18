export interface WebhookMessage {
	/** The same when a delivery is retried, so you can skip ones you've handled. */
	id: string;
	type: string;
	createdAt: string;
	data: { debtId: string; nudgeId?: string };
}

/**
 * Checks that a webhook came from Indebtio, and returns it. Pass the body
 * exactly as received, before any JSON parsing. Throws if the signature is
 * wrong or older than five minutes.
 */
export async function verifyWebhook(
	secret: string,
	signature: string | null | undefined,
	body: string,
	now = Date.now(),
): Promise<WebhookMessage> {
	const [, seconds, mac] = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(signature ?? "") ?? [];
	if (!seconds || !mac) throw new Error("The Indebtio-Signature header is missing or malformed.");
	if (Math.abs(now / 1000 - Number(seconds)) > 300) throw new Error("The signature is too old.");
	const encoder = new TextEncoder();
	const key = await crypto.subtle.importKey(
		"raw",
		encoder.encode(secret),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["verify"],
	);
	const bytes = Uint8Array.from(mac.match(/../g)!, (hex) => Number.parseInt(hex, 16));
	const valid = await crypto.subtle.verify(
		"HMAC",
		key,
		bytes,
		encoder.encode(`${seconds}.${body}`),
	);
	if (!valid) throw new Error("The signature doesn't match.");
	return JSON.parse(body) as WebhookMessage;
}
