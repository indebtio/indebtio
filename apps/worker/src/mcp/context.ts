import { getMcpAuthContext } from "agents/mcp/server";
import { env } from "cloudflare:workers";
import { AsyncLocalStorage } from "node:async_hooks";
import { today } from "../core/dates.ts";
import { getUser, type User } from "../db/users.ts";

export type AuthProps = { userId: string };

/** Debt page links: where they live and the key that encrypts them at rest. */
export const links = () => ({ baseUrl: env.PUBLIC_URL, key: env.LINK_KEY });

export type ToolContext = { http?: { authInfo?: { scopes?: string[] } } };

/**
 * Indebtio's own words (pages, results, errors) are English; the assistant
 * bridges to the user's language. Reused in the tools that write or relay text.
 */
export const LANGUAGE = {
	/** For text the other person will read: messages, notes, reasons. */
	drafting:
		"Write it in the language the user speaks with you, unless they say the other person reads another language. Keep it short, factual and kind, and show it to the user before it's saved or sent.",
	/** For results that carry the other person's own words. */
	relaying:
		"The other person's messages are exactly as they wrote them: if they're in another language than the user's, translate them for the user and say you did.",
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

/** Tools that change data need the "write" scope; the user may have granted only "read". */
export function requireWrite(context: ToolContext): void {
	if (!context.http?.authInfo?.scopes?.includes("write")) {
		throw new Error(
			'This assistant was only given read access. Reconnect Indebtio and allow "Create and change" to make changes.',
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
