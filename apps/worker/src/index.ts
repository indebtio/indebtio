import OAuthProvider, {
	insufficientScope,
	type OAuthResourceContext,
} from "@cloudflare/workers-oauth-provider";
import { createMcpHandler } from "agents/mcp/server";
import { env } from "cloudflare:workers";
import { runCron } from "./cron.ts";
import { createServer, type AuthProps } from "./mcp/server.ts";
import { app } from "./web/app.tsx";

const publicUrl = new URL(env.PUBLIC_URL);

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
		fetch(request: Request, env: Env, ctx: ExecutionContext) {
			// The provider has verified the token; it adds `auth` and `props` to ctx.
			const { auth } = ctx as unknown as OAuthResourceContext<AuthProps>;
			// Every MCP request needs "read"; write tools check "write" themselves.
			if (!auth.scope.includes("read")) return insufficientScope(auth, ["read"]);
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
	resourceMetadata: { resource: new URL("/mcp", publicUrl).toString() },
});

export default {
	fetch(request, env, ctx) {
		// www.indebt.io (and any other alias) permanently redirects to the canonical host.
		const url = new URL(request.url);
		if (url.hostname === `www.${publicUrl.hostname}`) {
			url.hostname = publicUrl.hostname;
			return Response.redirect(url.toString(), 301);
		}
		return provider.fetch(request, env, ctx);
	},
	scheduled(_controller, env, ctx) {
		ctx.waitUntil(runCron(env));
	},
} satisfies ExportedHandler<Env>;
