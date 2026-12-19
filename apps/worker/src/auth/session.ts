import type { Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { randomId, signToken, verifyToken } from "../crypto.ts";
import type { User } from "../db/users.ts";

const SESSION_COOKIE = "__Host-indebtio-session";
const FLOW_COOKIE = "__Host-indebtio-flow";
const SESSION_TTL = 60 * 60 * 24 * 30; // 30 days
const RECENT_MS = 10 * 60 * 1000;
const FLOW_TTL = 60 * 10; // 10 minutes

const cookieOptions = { path: "/", secure: true, httpOnly: true, sameSite: "Lax" } as const;

// Any Hono context whose bindings include our Env.
// oxlint-disable-next-line typescript/no-explicit-any
type Ctx = Context<any>;
const secret = (c: Ctx): string => (c.env as Env).SESSION_SECRET;

export async function startSession(c: Ctx, userId: string): Promise<void> {
	const id = randomId();
	const db = (c.env as Env).DB;
	await db.batch([
		// Signing in again replaces this browser's session.
		db.prepare("DELETE FROM sessions WHERE id = ?").bind((await sessionId(c)) ?? ""),
		db
			.prepare("INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, ?)")
			.bind(id, userId, new Date(Date.now() + SESSION_TTL * 1000).toISOString()),
	]);
	const token = await signToken(secret(c), "session", { sid: id }, SESSION_TTL);
	setCookie(c, SESSION_COOKIE, token, { ...cookieOptions, maxAge: SESSION_TTL });
}

async function sessionId(c: Ctx): Promise<string | null> {
	const cookie = getCookie(c, SESSION_COOKIE);
	const data = await verifyToken<{ sid?: string }>(secret(c), "session", cookie);
	return data?.sid ?? null;
}

/** Who is signed in. Null once the session was ended, whoever still has the cookie. */
export async function currentUser(c: Ctx): Promise<User | null> {
	const id = await sessionId(c);
	if (!id) return null;
	return (c.env as Env).DB.prepare(
		`SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
		 WHERE s.id = ? AND s.expires_at > ?`,
	)
		.bind(id, new Date().toISOString())
		.first<User>();
}

/**
 * Whether this browser signed in during the last 10 minutes. Asked before
 * anything that gives lasting access or can't be undone, so a stolen session
 * isn't enough for it.
 */
export async function signedInRecently(c: Ctx): Promise<boolean> {
	const row = await (c.env as Env).DB.prepare(
		"SELECT 1 FROM sessions WHERE id = ? AND created_at > ?",
	)
		.bind((await sessionId(c)) ?? "", new Date(Date.now() - RECENT_MS).toISOString())
		.first();
	return row !== null;
}

export async function endSession(c: Ctx): Promise<void> {
	const id = await sessionId(c);
	if (id) await (c.env as Env).DB.prepare("DELETE FROM sessions WHERE id = ?").bind(id).run();
	deleteCookie(c, SESSION_COOKIE, cookieOptions);
}

/** Signs the user out everywhere except in this browser. */
export async function endOtherSessions(c: Ctx, userId: string): Promise<void> {
	await (c.env as Env).DB.prepare("DELETE FROM sessions WHERE user_id = ? AND id <> ?")
		.bind(userId, (await sessionId(c)) ?? "")
		.run();
}

/**
 * Short-lived state for a multi-step sign-in flow (a passkey challenge or a
 * Google sign-in), kept in a signed cookie instead of server storage.
 */
export async function setFlow<T>(c: Ctx, kind: string, data: T): Promise<void> {
	const token = await signToken(secret(c), `flow:${kind}`, data, FLOW_TTL);
	setCookie(c, FLOW_COOKIE, token, { ...cookieOptions, maxAge: FLOW_TTL });
}

/** Reads and clears the flow state. A flow can only be completed once. */
export async function takeFlow<T>(c: Ctx, kind: string): Promise<T | null> {
	const data = await verifyToken<T>(secret(c), `flow:${kind}`, getCookie(c, FLOW_COOKIE));
	deleteCookie(c, FLOW_COOKIE, cookieOptions);
	return data;
}

/** Only same-site relative paths are allowed as post-sign-in destinations. */
export function safeNext(next: string | null | undefined): string {
	if (!next?.startsWith("/")) return "/account";
	// Parsed as browsers do: they drop tabs and newlines and read "\\" as "/", so
	// "/<tab>/evil.example" would leave the site.
	const here = "https://here.invalid";
	return URL.canParse(next, here) && new URL(next, here).origin === here ? next : "/account";
}
