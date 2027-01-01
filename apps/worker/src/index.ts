import { withCounts } from "./counts.ts";
import OAuthProvider, {
	insufficientScope,
	OAuthError,
	type OAuthResourceContext,
} from "@cloudflare/workers-oauth-provider";
import { createMcpHandler } from "agents/mcp/server";
import { env } from "cloudflare:workers";
import { logSecurity } from "./auth/log.ts";
import { mayGetAccess, mayRegister } from "./core/limits.ts";
import { runCron } from "./cron.ts";
import { createServer, type AuthProps } from "./mcp/server.ts";
import { app } from "./web/app.tsx";

const publicUrl = new URL(env.PUBLIC_URL);

/** Seconds an assistant can go unused before it has to be connected again. */
const UNUSED_FOR = 90 * 24 * 60 * 60;

const mcpHandler = createMcpHandler(createServer, {
	route: "/mcp",
	allowedHostnames: [publicUrl.hostname],
});

/**
 * One Worker is both the OAuth authorization server and the MCP resource
 * server. Requests to /mcp need a valid token for that resource; everything
 * else (sign-in, consent, account pages) goes to the Hono app.
 */
const provider = new OAuthProvider<Env>({
	apiRoute: "/mcp",
	apiHandler: {
		async fetch(request: Request, env: Env, ctx: ExecutionContext) {
			// The provider has verified the token; it adds `auth` and `props` to ctx.
			const { auth, props } = ctx as unknown as OAuthResourceContext<AuthProps>;
			// Every MCP request needs "read"; write tools check "write" themselves.
			if (!auth.scope.includes("read")) return insufficientScope(auth, ["read"]);
			const { success } = await env.MCP_RATE_LIMIT.limit({ key: props.userId });
			if (!success) {
				return Response.json(
					{
						jsonrpc: "2.0",
						id: null,
						error: { code: -32000, message: "Too many requests. Wait a minute, then try again." },
					},
					{ status: 429, headers: { "Retry-After": "60", "Cache-Control": "no-store" } },
				);
			}
			return mcpHandler(request, env, ctx);
		},
	},
	defaultHandler: { fetch: (request, env, ctx) => app.fetch(request, env, ctx) },
	authorizeEndpoint: "/authorize",
	tokenEndpoint: "/oauth/token",
	clientRegistrationEndpoint: "/oauth/register",
	clientIdMetadataDocumentEnabled: true,
	scopesSupported: ["read", "write", "offline_access"],
	requiredScopes: ["read"],
	// Runs once the code or refresh token is verified, before anything is stored.
	async tokenExchangeCallback({ userId }) {
		if (await mayGetAccess(env.DB, userId)) return;
		logSecurity("access_limited", { userId });
		// Not "invalid_grant", which would disconnect the assistant.
		throw new OAuthError("temporarily_unavailable", {
			description: "Too many renewals today. Try again later.",
			statusCode: 429,
			headers: { "Retry-After": "3600" },
		});
	},
	// Each renewal costs two of KV's free daily writes (src/core/limits.ts). Disconnecting
	// an assistant still ends its access right away.
	accessTokenTTL: 8 * 60 * 60,
	// An assistant stays connected for as long as it's used, and is forgotten after 90 days without.
	refreshTokenTTL: UNUSED_FOR,
	refreshTokenIdleTTL: UNUSED_FOR,
	resourceMetadata: { resource: new URL("/mcp", publicUrl).toString() },
});

export default {
	async fetch(request, env, ctx) {
		// www.indebt.io (and any other alias) permanently redirects to the canonical host.
		const url = new URL(request.url);
		if (url.hostname === `www.${publicUrl.hostname}`) {
			url.hostname = publicUrl.hostname;
			return Response.redirect(url.toString(), 301);
		}
		// The provider answers this itself, before the Hono app and its limits.
		if (url.pathname === "/oauth/register" && request.method === "POST") {
			const ip = request.headers.get("CF-Connecting-IP") ?? "local";
			if (!(await mayRegister(env, ip))) {
				logSecurity("registration_refused");
				return Response.json(
					{
						error: "temporarily_unavailable",
						error_description: "Too many registrations. Try again later.",
					},
					{ status: 429, headers: { "Retry-After": "3600", "Cache-Control": "no-store" } },
				);
			}
		}
		return withCounts(request, env.APP_COUNTS, ctx, () => provider.fetch(request, env, ctx));
	},
	scheduled(_controller, env, ctx) {
		ctx.waitUntil(runCron(env));
	},
} satisfies ExportedHandler<Env>;
