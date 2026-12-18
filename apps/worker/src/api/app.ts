/**
 * The REST API at /api/v1, for the user's own scripts. Requests carry a
 * personal API key, never a cookie, so the pages' cross-site check isn't needed.
 */
import { Hono, type Context } from "hono";
import type { z } from "zod";
import { DomainError, RateLimitError } from "../core/errors.ts";
import { exportJson } from "../core/export.ts";
import { createWebhook, deleteWebhook, listWebhooks } from "../core/webhooks.ts";
import { findApiKey, type ApiKey } from "../db/api-keys.ts";
import { asApiUser, currentUser } from "../mcp/context.ts";
import { openApi } from "./openapi.ts";
import { callerSchema, ROUTES, tool, type Route } from "./routes.ts";
import { webhookInput, type error } from "./schemas.ts";

type ApiEnv = { Bindings: Env; Variables: { key: ApiKey } };
type ApiError = z.infer<typeof error>["error"];

export const api = new Hono<ApiEnv>();

const fail = (
	c: Context<ApiEnv>,
	status: 400 | 401 | 403 | 404 | 422 | 429 | 500,
	code: ApiError["code"],
	message: string,
	issues?: ApiError["issues"],
) => c.json({ error: { code, message, issues } satisfies ApiError }, status);

api.get("/openapi.json", (c) => {
	c.header("Access-Control-Allow-Origin", "*");
	c.header("Cache-Control", "public, max-age=3600");
	return c.json(openApi(c.env.PUBLIC_URL));
});

api.use(async (c, next) => {
	c.header("Cache-Control", "private, no-store");
	const key = await findApiKey(c.env.DB, c.req.header("Authorization"));
	if (!key) {
		c.header("WWW-Authenticate", "Bearer");
		return fail(c, 401, "unauthorized", "Send an API key: Authorization: Bearer indebtio_…");
	}
	const { success } = await c.env.API_RATE_LIMIT.limit({ key: key.id });
	if (!success) {
		c.header("Retry-After", "60");
		return fail(c, 429, "rate_limited", "Each key can make 60 requests a minute.");
	}
	if (c.req.method !== "GET" && !key.can_write) {
		return fail(c, 403, "read_only_key", "This API key can only read.");
	}
	c.set("key", key);
	return next();
});

api.onError((error, c) => {
	if (error instanceof InvalidInput) {
		return fail(c, 400, "invalid_request", error.message, error.issues);
	}
	if (error instanceof RateLimitError) {
		c.header("Retry-After", "60");
		return fail(c, 429, "rate_limited", error.message);
	}
	if (error instanceof DomainError) {
		return error.missing
			? fail(c, 404, "not_found", error.message)
			: fail(c, 422, "not_possible", error.message);
	}
	console.error("api request failed", error);
	return fail(c, 500, "internal", "Something went wrong. Try again.");
});

api.notFound((c) => fail(c, 404, "not_found", "There's nothing at this address."));

/** Input that doesn't fit the schema; answered as a 400. */
class InvalidInput extends Error {
	constructor(
		message: string,
		readonly issues?: ApiError["issues"],
	) {
		super(message);
	}
}

/** The query (GET, DELETE) or JSON body, checked. */
async function readInput<T extends z.ZodType>(c: Context<ApiEnv>, schema: T): Promise<z.output<T>> {
	let sent: unknown = {};
	if (c.req.method === "GET" || c.req.method === "DELETE") sent = c.req.query();
	else {
		const text = await c.req.text();
		try {
			if (text) sent = JSON.parse(text);
		} catch {
			throw new InvalidInput("The body isn't valid JSON.");
		}
	}
	const parsed = schema.safeParse(sent);
	if (parsed.success) return parsed.data;
	throw new InvalidInput(
		"The input isn't valid.",
		parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
	);
}

async function run(c: Context<ApiEnv>, route: Route) {
	const sent = await readInput(c, callerSchema(route));
	const key = c.get("key");
	const input = { ...sent, ...route.fixed, ...c.req.param() };
	const scopes = key.can_write ? ["read", "write"] : ["read"];
	const { structuredContent } = await asApiUser(key.user_id, () =>
		tool(route.tool).handler(input, { http: { authInfo: { scopes } } }),
	);
	// Both are there to guide an assistant.
	const { nextSteps: _, now: __, ...data } = structuredContent;
	return c.json(data, route.status ?? 200);
}

for (const route of ROUTES) {
	api.on(route.method.toUpperCase(), route.path, (c) => run(c, route));
}

// Webhooks have no tool: text from the other person reaches the assistant, and
// must never be able to send the user's events somewhere.
api.get("/webhooks", async (c) =>
	c.json({ webhooks: await listWebhooks(c.env.DB, c.get("key").user_id) }),
);
api.post("/webhooks", async (c) => {
	const input = await readInput(c, webhookInput);
	const webhook = await createWebhook(c.env.DB, c.env.LINK_KEY, c.get("key").user_id, input);
	return c.json({ webhook }, 201);
});
api.delete("/webhooks/:webhookId", async (c) => {
	await deleteWebhook(c.env.DB, c.get("key").user_id, c.req.param("webhookId"));
	return c.json({ deleted: true });
});

// Not export_data: that tool packs the data in text, and leaves it out when it's long.
api.get("/export", (c) =>
	asApiUser(c.get("key").user_id, async () =>
		c.json(await exportJson(c.env.DB, await currentUser())),
	),
);
