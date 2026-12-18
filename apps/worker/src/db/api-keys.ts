/** Personal API keys. The key is random and shown once; only its hash is stored. */
import { DomainError } from "../core/errors.ts";
import { randomId, sha256Hex } from "../crypto.ts";

const PREFIX = "indebtio_";
const MAX_KEYS = 10;

export interface ApiKey {
	id: string;
	user_id: string;
	name: string;
	can_write: number;
	created_at: string;
	last_used_at: string | null;
}

export async function createApiKey(
	db: D1Database,
	userId: string,
	input: { name: string; canWrite: boolean },
): Promise<string> {
	const key = PREFIX + randomId(32);
	const { meta } = await db
		.prepare(
			`INSERT INTO api_keys (id, user_id, name, key_hash, can_write)
			 SELECT ?1, ?2, ?3, ?4, ?5 WHERE (SELECT COUNT(*) FROM api_keys WHERE user_id = ?2) < ${MAX_KEYS}`,
		)
		.bind(
			randomId(),
			userId,
			input.name.trim().slice(0, 60) || "API key",
			await sha256Hex(key),
			input.canWrite ? 1 : 0,
		)
		.run();
	if (!meta.changes) {
		throw new DomainError(`You can have ${MAX_KEYS} API keys. Delete one you don't use first.`);
	}
	return key;
}

export async function listApiKeys(db: D1Database, userId: string): Promise<ApiKey[]> {
	const { results } = await db
		.prepare(
			`SELECT id, user_id, name, can_write, created_at, last_used_at FROM api_keys
			 WHERE user_id = ? ORDER BY created_at DESC`,
		)
		.bind(userId)
		.all<ApiKey>();
	return results;
}

export async function deleteApiKey(db: D1Database, userId: string, id: string): Promise<void> {
	await db.prepare("DELETE FROM api_keys WHERE id = ? AND user_id = ?").bind(id, userId).run();
}

/** The key in an Authorization header, or null if it's missing, malformed or deleted. */
export async function findApiKey(
	db: D1Database,
	authorization: string | undefined,
): Promise<ApiKey | null> {
	const key = /^Bearer (indebtio_[\w-]{43})$/i.exec(authorization ?? "")?.[1];
	if (!key) return null;
	const found = await db
		.prepare(
			"SELECT id, user_id, name, can_write, created_at, last_used_at FROM api_keys WHERE key_hash = ?",
		)
		.bind(await sha256Hex(key))
		.first<ApiKey>();
	// Once a day is enough to tell which keys are in use, and saves a write on every call.
	const day = new Date().toISOString().slice(0, 10);
	if (found && (found.last_used_at ?? "") < day) {
		await db.prepare("UPDATE api_keys SET last_used_at = ? WHERE id = ?").bind(day, found.id).run();
	}
	return found;
}
