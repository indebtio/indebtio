/**
 * The debt page's link and access code. The link (/d/<token>) lets anyone who
 * holds it view the debt; the 6-digit code, shared separately, lets them act.
 * The code is stored only as a hash. The link is stored as a hash (for lookup)
 * and encrypted with LINK_KEY (so reminders can include it), so a database leak
 * alone reveals neither.
 */
import { base64url, fromBase64url, randomId, sha256Hex } from "../crypto.ts";

export const MAX_FAILED_ATTEMPTS = 5;
const LOCK_MINUTES = 60;

export interface AccessRow {
	id: string;
	debt_id: string;
	token_hash: string;
	code_hash: string;
	failed_attempts: number;
	locked_until: string | null;
	created_at: string;
}

/** A 6-digit code without modulo bias. */
function randomCode(): string {
	const buffer = new Uint32Array(1);
	const limit = 4_294_000_000; // largest multiple of 1,000,000 below 2^32
	for (;;) {
		crypto.getRandomValues(buffer);
		if (buffer[0]! < limit) return String(buffer[0]! % 1_000_000).padStart(6, "0");
	}
}

/**
 * A link token that Cloudflare's logs hide. They redact long ids in addresses
 * only with at least two digits, capitals and small letters each; about one
 * random token in eight has fewer and would be logged in full.
 */
export function randomToken(): string {
	for (;;) {
		const token = randomId(16);
		if ([/\d/g, /[A-Z]/g, /[a-z]/g].every((kind) => (token.match(kind) ?? []).length >= 2)) {
			return token;
		}
	}
}

/** The code hash is salted with the token, which is never stored. */
function codeHash(token: string, code: string): Promise<string> {
	return sha256Hex(`${token}:${code}`);
}

export function debtUrl(baseUrl: string, token: string): string {
	return new URL(`/d/${token}`, baseUrl).toString();
}

/** Where debt pages live, and the key that keeps their links encrypted at rest. */
export interface Links {
	baseUrl: string;
	/** LINK_KEY: 32 random bytes, base64url. */
	key: string;
}

function linkKey(key: string): Promise<CryptoKey> {
	return crypto.subtle.importKey("raw", fromBase64url(key), "AES-GCM", false, [
		"encrypt",
		"decrypt",
	]);
}

/** The token, encrypted with AES-GCM and bound to its debt: "iv.ciphertext". */
async function encryptToken(links: Links, debtId: string, token: string): Promise<string> {
	const iv = crypto.getRandomValues(new Uint8Array(12));
	const sealed = await crypto.subtle.encrypt(
		{ name: "AES-GCM", iv, additionalData: new TextEncoder().encode(debtId) },
		await linkKey(links.key),
		new TextEncoder().encode(token),
	);
	return `${base64url(iv)}.${base64url(new Uint8Array(sealed))}`;
}

/**
 * The debt page link, for reminders. Null if the link predates encryption or
 * the key changed: regenerate_access makes a new one.
 */
export async function readLink(
	db: D1Database,
	links: Links,
	debtId: string,
): Promise<string | null> {
	const row = await db
		.prepare("SELECT token_cipher FROM debt_access WHERE debt_id = ?")
		.bind(debtId)
		.first<{ token_cipher: string | null }>();
	return decryptLink(links, debtId, row?.token_cipher);
}

/** As readLink, for a token_cipher that was already read. */
export async function decryptLink(
	links: Links,
	debtId: string,
	tokenCipher: string | null | undefined,
): Promise<string | null> {
	const [iv, sealed] = tokenCipher?.split(".") ?? [];
	if (!iv || !sealed) return null;
	try {
		const token = await crypto.subtle.decrypt(
			{ name: "AES-GCM", iv: fromBase64url(iv), additionalData: new TextEncoder().encode(debtId) },
			await linkKey(links.key),
			fromBase64url(sealed),
		);
		return debtUrl(links.baseUrl, new TextDecoder().decode(token));
	} catch {
		return null;
	}
}

/**
 * Writes a new link and code for a debt, replacing any old ones. Returns them in
 * the clear. The code is only ever stored as a hash, so this is the one time it's shown.
 */
export async function issueAccess(
	db: D1Database,
	debtId: string,
	links: Links,
): Promise<{ statement: D1PreparedStatement; url: string; code: string }> {
	const token = randomToken();
	const code = randomCode();
	const statement = db
		.prepare(
			`INSERT INTO debt_access (id, debt_id, token_hash, code_hash, token_cipher) VALUES (?, ?, ?, ?, ?)
			 ON CONFLICT (debt_id) DO UPDATE SET id = excluded.id, token_hash = excluded.token_hash,
			   code_hash = excluded.code_hash, token_cipher = excluded.token_cipher,
			   failed_attempts = 0, locked_until = NULL,
			   created_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`,
		)
		.bind(
			randomId(),
			debtId,
			await sha256Hex(token),
			await codeHash(token, code),
			await encryptToken(links, debtId, token),
		);
	return {
		statement,
		url: debtUrl(links.baseUrl, token),
		code: `${code.slice(0, 3)} ${code.slice(3)}`,
	};
}

export async function findAccess(db: D1Database, token: string): Promise<AccessRow | null> {
	if (!/^[A-Za-z0-9_-]{16,64}$/.test(token)) return null;
	return db
		.prepare("SELECT * FROM debt_access WHERE token_hash = ?")
		.bind(await sha256Hex(token))
		.first<AccessRow>();
}

export function isLocked(access: AccessRow, now = new Date()): boolean {
	return Boolean(access.locked_until && new Date(access.locked_until) > now);
}

export type CodeCheck = "ok" | "wrong" | "locked";

/**
 * Checks a code typed on the debt page. Five wrong attempts lock actions on
 * the debt for an hour; a correct code resets the count.
 */
export async function checkCode(
	db: D1Database,
	access: AccessRow,
	token: string,
	code: string,
): Promise<CodeCheck> {
	// Every attempt is counted before the code is compared, in one statement.
	// Counting afterwards would let guesses sent at the same moment all through.
	const now = new Date();
	const attempt = await db
		.prepare(
			// An expired lock starts a fresh count.
			`UPDATE debt_access SET
			   failed_attempts = CASE WHEN locked_until IS NULL THEN (failed_attempts + 1) % ?2 ELSE 1 END,
			   locked_until = CASE WHEN locked_until IS NULL AND failed_attempts + 1 >= ?2 THEN ?3 END
			 WHERE id = ?1 AND (locked_until IS NULL OR locked_until <= ?4)
			 RETURNING locked_until`,
		)
		.bind(
			access.id,
			MAX_FAILED_ATTEMPTS,
			new Date(now.getTime() + LOCK_MINUTES * 60_000).toISOString(),
			now.toISOString(),
		)
		.first<{ locked_until: string | null }>();
	if (!attempt) return "locked";
	const digits = code.replace(/\D/g, "");
	if (digits.length === 6 && (await codeHash(token, digits)) === access.code_hash) {
		await db
			.prepare("UPDATE debt_access SET failed_attempts = 0, locked_until = NULL WHERE id = ?")
			.bind(access.id)
			.run();
		return "ok";
	}
	return attempt.locked_until ? "locked" : "wrong";
}
