/**
 * Daily limits on what writes to KV: assistants registering themselves
 * (/oauth/register, where nobody is signed in), connecting and renewing their
 * access. KV's free tier allows about 1,000 writes a day. Without limits anyone
 * could use those up, and no assistant could renew its access.
 * Answers on debt pages are limited too, for the database's own daily writes.
 */
import { sha256Hex } from "../crypto.ts";

/** Assistants' servers connect many people from one address, so this isn't tiny. */
export const REGISTRATIONS_PER_IP = 100;
/** Leaves most of the KV writes for assistants that are already connected. */
export const REGISTRATIONS_PER_DAY = 400;

/**
 * Connections and renewals per user. Access lasts 8 hours, so an assistant in
 * use all day renews 3 times; this leaves room for many.
 */
export const ACCESS_PER_USER = 60;

/** Counts one more, unless today's limit is reached. At the limit nothing is written. */
async function countToday(
	db: D1Database,
	day: string,
	name: string,
	limit: number,
): Promise<boolean> {
	const row = await db
		.prepare(
			`INSERT INTO daily_counts (day, name, n) VALUES (?1, ?2, 1)
			 ON CONFLICT (day, name) DO UPDATE SET n = n + 1 WHERE n < ?3 RETURNING n`,
		)
		.bind(day, name, limit)
		.first();
	return row !== null;
}

/** One IPv6 customer has a whole /64, so those count together. */
export function network(ip: string): string {
	if (!ip.includes(":")) return ip;
	const [head = "", tail] = ip.split("::");
	const start = head ? head.split(":") : [];
	const end = tail ? tail.split(":") : [];
	const zeros = tail === undefined ? 0 : 8 - start.length - end.length;
	return [...start, ...Array<string>(Math.max(0, zeros)).fill("0"), ...end].slice(0, 4).join(":");
}

export async function mayRegister(env: Env, ip: string, now = new Date()): Promise<boolean> {
	const { success } = await env.AUTH_RATE_LIMIT.limit({ key: `register:${ip}` });
	if (!success) return false;
	const day = now.toISOString().slice(0, 10);
	// Only a keyed hash that changes every day: the address itself isn't stored.
	const who = await sha256Hex(`${env.SESSION_SECRET}:register:${day}:${network(ip)}`);
	return (
		(await countToday(env.DB, day, `register:${who}`, REGISTRATIONS_PER_IP)) &&
		(await countToday(env.DB, day, "register", REGISTRATIONS_PER_DAY))
	);
}

/** Whether this user's assistants may get or renew access once more today. */
export function mayGetAccess(db: D1Database, userId: string, now = new Date()): Promise<boolean> {
	return countToday(db, now.toISOString().slice(0, 10), `access:${userId}`, ACCESS_PER_USER);
}

/** Answers on one debt page a day: far more than a real conversation needs. */
export const ANSWERS_PER_DAY = 100;
/** Abuse reports on one debt a day. They need only the link, and each alerts the operator. */
export const REPORTS_PER_DAY = 5;

/**
 * Whether a debt page takes one more answer now. Each is several database writes and a
 * notification. Abuse reports count apart, so nobody can block them by using up the rest.
 */
export async function mayAnswer(
	env: Env,
	debtId: string,
	kind: "answer" | "abuse",
	now = new Date(),
): Promise<boolean> {
	const key = `${kind}:${debtId}`;
	const { success } = await env.AUTH_RATE_LIMIT.limit({ key });
	if (!success) return false;
	const limit = kind === "abuse" ? REPORTS_PER_DAY : ANSWERS_PER_DAY;
	return countToday(env.DB, now.toISOString().slice(0, 10), key, limit);
}

/** The cron job's part: forgets old counts and sessions that have expired. */
export async function cleanUp(db: D1Database, now = new Date()): Promise<void> {
	await db.batch([
		db.prepare("DELETE FROM daily_counts WHERE day < ?").bind(now.toISOString().slice(0, 10)),
		db.prepare("DELETE FROM sessions WHERE expires_at < ?").bind(now.toISOString()),
	]);
}
