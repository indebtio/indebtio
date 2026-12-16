import type { Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { signToken, verifyToken } from "../crypto.ts";

const SESSION_COOKIE = "__Host-indebtio-session";
const FLOW_COOKIE = "__Host-indebtio-flow";
const SESSION_TTL = 60 * 60 * 24 * 30; // 30 days
const FLOW_TTL = 60 * 10; // 10 minutes

const cookieOptions = { path: "/", secure: true, httpOnly: true, sameSite: "Lax" } as const;

// Any Hono context whose bindings include our Env.
// oxlint-disable-next-line typescript/no-explicit-any
type Ctx = Context<any>;
const secret = (c: Ctx): string => (c.env as Env).SESSION_SECRET;

export async function startSession(c: Ctx, userId: string): Promise<void> {
	const token = await signToken(secret(c), "session", { uid: userId }, SESSION_TTL);
	setCookie(c, SESSION_COOKIE, token, { ...cookieOptions, maxAge: SESSION_TTL });
}

export async function sessionUserId(c: Ctx): Promise<string | null> {
	const data = await verifyToken<{ uid: string }>(
		secret(c),
		"session",
		getCookie(c, SESSION_COOKIE),
	);
	return data?.uid ?? null;
}

export function endSession(c: Ctx): void {
	deleteCookie(c, SESSION_COOKIE, cookieOptions);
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
	if (!next || !next.startsWith("/") || next.startsWith("//") || next.startsWith("/\\"))
		return "/account";
	return next;
}
