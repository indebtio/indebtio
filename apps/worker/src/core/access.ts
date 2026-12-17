/**
 * The debt page's link and access code. The link (/d/<token>) lets anyone who
 * holds it view the debt; the 6-digit code, shared separately, lets them act.
 * Only hashes are stored, so a database leak reveals neither.
 */
import { randomId, sha256Hex } from "../crypto.ts";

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

/** The code hash is salted with the token, which is never stored. */
function codeHash(token: string, code: string): Promise<string> {
	return sha256Hex(`${token}:${code}`);
}

export function debtUrl(baseUrl: string, token: string): string {
	return new URL(`/d/${token}`, baseUrl).toString();
}

/** Writes a new link and code for a debt, replacing any old ones. Returns them in the clear, once. */
export async function issueAccess(
	db: D1Database,
	debtId: string,
	baseUrl: string,
): Promise<{ statement: D1PreparedStatement; url: string; code: string }> {
	const token = randomId(16);
	const code = randomCode();
	const statement = db
		.prepare(
			`INSERT INTO debt_access (id, debt_id, token_hash, code_hash) VALUES (?, ?, ?, ?)
			 ON CONFLICT (debt_id) DO UPDATE SET id = excluded.id, token_hash = excluded.token_hash,
			   code_hash = excluded.code_hash, failed_attempts = 0, locked_until = NULL,
			   created_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`,
		)
		.bind(randomId(), debtId, await sha256Hex(token), await codeHash(token, code));
	return { statement, url: debtUrl(baseUrl, token), code: `${code.slice(0, 3)} ${code.slice(3)}` };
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
	if (isLocked(access)) return "locked";
	const digits = code.replace(/\D/g, "");
	if (digits.length === 6 && (await codeHash(token, digits)) === access.code_hash) {
		await db
			.prepare("UPDATE debt_access SET failed_attempts = 0, locked_until = NULL WHERE id = ?")
			.bind(access.id)
			.run();
		return "ok";
	}
	// An expired lock starts a fresh count.
	const failed = (access.locked_until ? 0 : access.failed_attempts) + 1;
	const lock = failed >= MAX_FAILED_ATTEMPTS;
	await db
		.prepare("UPDATE debt_access SET failed_attempts = ?, locked_until = ? WHERE id = ?")
		.bind(
			lock ? 0 : failed,
			lock ? new Date(Date.now() + LOCK_MINUTES * 60_000).toISOString() : null,
			access.id,
		)
		.run();
	return lock ? "locked" : "wrong";
}
