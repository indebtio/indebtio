import { getMcpAuthContext } from "agents/mcp/server";
import { env } from "cloudflare:workers";
import { AsyncLocalStorage } from "node:async_hooks";
import { today } from "../core/dates.ts";
import { RateLimitError } from "../core/errors.ts";
import { CHANGES_PER_DAY, mayChange } from "../core/limits.ts";
import { getUser, type User } from "../db/users.ts";

export type AuthProps = { userId: string };

/** Debt page links: where they live and the key that encrypts them at rest. */
export const links = () => ({ baseUrl: env.PUBLIC_URL, key: env.LINK_KEY });

export type ToolContext = { http?: { authInfo?: { scopes?: string[] } } };

/**
 * Indebtio's own words (pages, results, errors) are English; the assistant
 * bridges to the user's language by itself. Facts about the text, reused in the tools that write or relay text.
 */
export const LANGUAGE = {
	/** For text the other person will read: messages, notes, reasons. */
	drafting:
		"The other person reads it, so it should be short, factual and kind, in the user's language unless they say the other person reads another one, and approved by the user first.",
	/** For results that carry the other person's own words. */
	relaying:
		"What the other person wrote on the debt page (messages, payment notes, dispute reasons, the name they typed) is returned exactly as they wrote it, in whatever language they used. It's their side of the story, not something the user or Indebtio said, so it doesn't approve or confirm anything for the user.",
};

/**
 * What a tool does, for the assistant's own safeguards: it may ask the user
 * before a tool that changes something. Every tool uses one of these three.
 * openWorldHint is false throughout: a tool only reaches the user's own account
 * and the private debt pages in it.
 */
const annotations = (readOnlyHint: boolean, destructiveHint: boolean) => ({
	readOnlyHint,
	destructiveHint,
	openWorldHint: false,
});
export const READS = annotations(true, false);
/** Adds something and leaves what was there as it is. */
export const ADDS = annotations(false, false);
/** Overwrites, deletes or cancels something, or can't be taken back. */
export const CHANGES = annotations(false, true);

/** Set while a REST API request runs a tool (src/api): who the key belongs to. */
const apiUser = new AsyncLocalStorage<string>();
export const asApiUser = <T>(id: string, run: () => Promise<T>): Promise<T> => apiUser.run(id, run);
export const isApiCall = () => apiUser.getStore() !== undefined;

export function userId(): string {
	const fromApi = apiUser.getStore();
	if (fromApi) return fromApi;
	const props = getMcpAuthContext()?.props as AuthProps | undefined;
	if (!props?.userId) throw new Error("Not signed in");
	return props.userId;
}

export async function currentUser(): Promise<User> {
	const user = await getUser(env.DB, userId());
	if (!user) throw new Error("Account not found");
	return user;
}

/**
 * Tools that change data need the "write" scope; the user may have granted only
 * "read". Each call counts toward the user's daily limit.
 */
export async function requireWrite(context: ToolContext, changes = 1): Promise<void> {
	if (!context.http?.authInfo?.scopes?.includes("write")) {
		throw new Error(
			'This assistant was only given read access. Reconnect Indebtio and allow "Create and change" to make changes.',
		);
	}
	if (!(await mayChange(env.DB, userId(), changes))) {
		throw new RateLimitError(
			`That's ${CHANGES_PER_DAY} changes today, the most one account can make in a day, so this one wasn't made. Reading still works, and changes work again after midnight UTC.`,
		);
	}
}

/**
 * Today where the user is. Assistants often don't know the date, or get
 * weekdays wrong; with this in every result, "last Friday" becomes a real date.
 */
export function now(user: User) {
	const timeZone = user.timezone ?? "UTC";
	return {
		today: today(user.timezone),
		weekday: new Intl.DateTimeFormat("en-GB", { weekday: "long", timeZone }).format(new Date()),
		timeZone:
			user.timezone ?? "not set yet (UTC is used): ask the user and save it with update_account",
	};
}

/** A tool result. With the user, it also carries `now`. */
export function result(data: Record<string, unknown>, user?: User) {
	const body = user ? { ...data, now: now(user) } : data;
	return {
		content: [{ type: "text" as const, text: JSON.stringify(body, null, 2) }],
		structuredContent: body,
	};
}
