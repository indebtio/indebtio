import { randomId, sha256Hex } from "../crypto.ts";

export interface User {
	id: string;
	display_name: string;
	home_currency: string | null;
	timezone: string | null;
	retention_months: 3 | 12 | 36;
	/** When get_briefing last ran; its news starts after this. */
	briefing_seen_at: string | null;
	/** Set by the operator after abuse reports: no new debt pages. */
	blocked_at: string | null;
	/** Part of what a remembered approval is tied to; see forgetConsents. */
	consent_version: number;
	/** How to pay the user, shown on their debt pages (src/core/pay.ts). */
	pay_name: string | null;
	pay_iban: string | null;
	pay_link: string | null;
	pay_note: string | null;
	/** The hash of the private calendar's token (src/core/calendar.ts). */
	calendar_hash: string | null;
	created_at: string;
	updated_at: string;
}

export interface PasskeyCredential {
	id: string;
	user_id: string;
	external_id: string;
	public_key: ArrayBuffer;
	counter: number;
	transports: string | null;
}

export type ProfileUpdate = Partial<Pick<User, "display_name" | "home_currency" | "timezone">>;

export async function getUser(db: D1Database, id: string): Promise<User | null> {
	return db.prepare("SELECT * FROM users WHERE id = ?").bind(id).first<User>();
}

export async function createUser(
	db: D1Database,
	displayName: string,
	id = randomId(),
): Promise<User> {
	const user = await db
		.prepare("INSERT INTO users (id, display_name) VALUES (?, ?) RETURNING *")
		.bind(id, displayName)
		.first<User>();
	if (!user) throw new Error("Failed to create user");
	return user;
}

export async function updateUser(
	db: D1Database,
	id: string,
	update: ProfileUpdate,
): Promise<User | null> {
	const entries = Object.entries(update).filter(([, value]) => value !== undefined);
	if (entries.length === 0) return getUser(db, id);
	// Column names come from the typed ProfileUpdate keys, never from user input.
	const assignments = entries.map(([column]) => `${column} = ?`).join(", ");
	return db
		.prepare(
			`UPDATE users SET ${assignments}, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ? RETURNING *`,
		)
		.bind(...entries.map(([, value]) => value), id)
		.first<User>();
}

export async function addPasskey(
	db: D1Database,
	userId: string,
	credential: { id: string; publicKey: Uint8Array; counter: number; transports?: string[] },
	label: string | null,
): Promise<void> {
	await db
		.prepare(
			"INSERT INTO credentials (id, user_id, type, external_id, public_key, counter, transports, label) VALUES (?, ?, 'passkey', ?, ?, ?, ?, ?)",
		)
		.bind(
			randomId(),
			userId,
			credential.id,
			credential.publicKey,
			credential.counter,
			credential.transports ? JSON.stringify(credential.transports) : null,
			label,
		)
		.run();
}

export async function findPasskey(
	db: D1Database,
	credentialId: string,
): Promise<PasskeyCredential | null> {
	return db
		.prepare(
			"SELECT id, user_id, external_id, public_key, counter, transports FROM credentials WHERE type = 'passkey' AND external_id = ?",
		)
		.bind(credentialId)
		.first<PasskeyCredential>();
}

export async function listPasskeyIds(db: D1Database, userId: string): Promise<string[]> {
	const { results } = await db
		.prepare("SELECT external_id FROM credentials WHERE type = 'passkey' AND user_id = ?")
		.bind(userId)
		.all<{ external_id: string }>();
	return results.map((row) => row.external_id);
}

export async function touchPasskey(db: D1Database, id: string, counter: number): Promise<void> {
	await db
		.prepare(
			"UPDATE credentials SET counter = ?, last_used_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?",
		)
		.bind(counter, id)
		.run();
}

export async function findGoogleUser(db: D1Database, subject: string): Promise<string | null> {
	const row = await db
		.prepare("SELECT user_id FROM credentials WHERE type = 'google' AND external_id = ?")
		.bind(subject)
		.first<{ user_id: string }>();
	return row?.user_id ?? null;
}

export async function addGoogle(db: D1Database, userId: string, subject: string): Promise<void> {
	await db
		.prepare("INSERT INTO credentials (id, user_id, type, external_id) VALUES (?, ?, 'google', ?)")
		.bind(randomId(), userId, subject)
		.run();
}

/**
 * Removes Google as a sign-in method. Refuses if it's the only one, which would
 * lock the user out: there is no email to recover with.
 */
export async function removeGoogle(db: D1Database, userId: string): Promise<boolean> {
	const { meta } = await db
		.prepare(
			`DELETE FROM credentials WHERE user_id = ?1 AND type = 'google' AND EXISTS (
			   SELECT 1 FROM credentials WHERE user_id = ?1
			     AND (type = 'passkey' OR (type = 'recovery_code' AND used_at IS NULL)))`,
		)
		.bind(userId)
		.run();
	return meta.changes > 0;
}

export interface PasskeyInfo {
	id: string;
	label: string | null;
	created_at: string;
	last_used_at: string | null;
}

/** For the account page. */
export async function listPasskeys(db: D1Database, userId: string): Promise<PasskeyInfo[]> {
	const { results } = await db
		.prepare(
			`SELECT id, label, created_at, last_used_at FROM credentials
			 WHERE type = 'passkey' AND user_id = ? ORDER BY created_at DESC`,
		)
		.bind(userId)
		.all<PasskeyInfo>();
	return results;
}

/** Removes a passkey, for example of a lost phone. Like removeGoogle, never the only way in. */
export async function removePasskey(db: D1Database, userId: string, id: string): Promise<boolean> {
	const { meta } = await db
		.prepare(
			`DELETE FROM credentials WHERE id = ?2 AND user_id = ?1 AND type = 'passkey' AND EXISTS (
			   SELECT 1 FROM credentials WHERE user_id = ?1 AND id <> ?2
			     AND (type IN ('passkey', 'google') OR (type = 'recovery_code' AND used_at IS NULL)))`,
		)
		.bind(userId, id)
		.run();
	return meta.changes > 0;
}

/** Makes browsers forget which assistants this user approved. */
export async function forgetConsents(db: D1Database, userId: string): Promise<void> {
	await db
		.prepare("UPDATE users SET consent_version = consent_version + 1 WHERE id = ?")
		.bind(userId)
		.run();
}

// Recovery codes: 10 codes of 12 characters from an unambiguous alphabet
// (about 60 bits each), shown once, stored as SHA-256 hashes, single use.
const RECOVERY_ALPHABET = "ABCDEFGHJKMNPQRSTVWXYZ23456789";

export function normaliseRecoveryCode(code: string): string {
	return code.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

function newRecoveryCode(): string {
	// Rejection sampling keeps every character equally likely.
	const limit = 256 - (256 % RECOVERY_ALPHABET.length);
	let chars = "";
	while (chars.length < 12) {
		for (const byte of crypto.getRandomValues(new Uint8Array(16))) {
			if (byte < limit && chars.length < 12)
				chars += RECOVERY_ALPHABET[byte % RECOVERY_ALPHABET.length];
		}
	}
	return `${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8)}`;
}

/** Replaces all of a user's recovery codes and returns the new ones in plain text (shown once). */
export async function regenerateRecoveryCodes(db: D1Database, userId: string): Promise<string[]> {
	const codes = Array.from({ length: 10 }, newRecoveryCode);
	const hashes = await Promise.all(codes.map((code) => sha256Hex(normaliseRecoveryCode(code))));
	await db.batch([
		db.prepare("DELETE FROM credentials WHERE type = 'recovery_code' AND user_id = ?").bind(userId),
		...hashes.map((hash) =>
			db
				.prepare(
					"INSERT INTO credentials (id, user_id, type, external_id) VALUES (?, ?, 'recovery_code', ?)",
				)
				.bind(randomId(), userId, hash),
		),
	]);
	return codes;
}

/** Consumes a recovery code. Returns the user ID, or null if the code is unknown or already used. */
export async function useRecoveryCode(db: D1Database, code: string): Promise<string | null> {
	const hash = await sha256Hex(normaliseRecoveryCode(code));
	const row = await db
		.prepare(
			"UPDATE credentials SET used_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE type = 'recovery_code' AND external_id = ? AND used_at IS NULL RETURNING user_id",
		)
		.bind(hash)
		.first<{ user_id: string }>();
	return row?.user_id ?? null;
}

export async function countUnusedRecoveryCodes(db: D1Database, userId: string): Promise<number> {
	const row = await db
		.prepare(
			"SELECT COUNT(*) AS n FROM credentials WHERE type = 'recovery_code' AND user_id = ? AND used_at IS NULL",
		)
		.bind(userId)
		.first<{ n: number }>();
	return row?.n ?? 0;
}
