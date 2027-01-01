import { bindings, defineConfig, triggers } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

/**
 * Indebtio Worker: MCP server (/mcp), OAuth 2.1 authorization server,
 * sign-in pages, the debt pages and the reminder cron job.
 *
 * `mode` is "development" under `cf dev`, "test" under Vitest and
 * "production" for builds and deploys.
 */
/** The local development database. Not a real Cloudflare database. */
export const LOCAL_DB_ID = "00000000-0000-4000-8000-000000000001";

declare const process: { env: Record<string, string | undefined> };
// Only the upstream production deployment gets a private counting binding.
// Local builds, forks and self-hosted copies have no reporting destination.
const hostedCounts =
	process.env["GITHUB_REPOSITORY_ID"] === "1499768768" &&
	process.env["GITHUB_REF"] === "refs/heads/main" &&
	process.env["GITHUB_JOB"] === "deploy";

export default defineConfig(({ mode }) => {
	const production = mode === "production";
	return {
		worker: {
			name: "indebtio",
			compatibilityDate: "2026-12-08",
			// nodejs_compat: agents/mcp/server uses AsyncLocalStorage.
			// global_fetch_strictly_public: OAuth client metadata documents may only be fetched from public URLs.
			compatibilityFlags: ["nodejs_compat", "global_fetch_strictly_public"],
			entrypoint,
			observability: { enabled: true },
			// Every 15 minutes: fire due reminders as push notifications (src/cron.ts).
			triggers: [triggers.scheduled({ schedule: "*/15 * * * *" })],
			// www.indebt.io only redirects to indebt.io (see src/index.ts).
			domains: production ? ["indebt.io", "www.indebt.io"] : undefined,
			env: {
				...(hostedCounts && mode === "production"
					? {
							APP_FLAGS: bindings.worker({
								worker: "scalable-analytics",
								exportName: "IndebtioFlags",
							}),
							APP_COUNTS: bindings.worker({
								worker: "scalable-analytics",
								exportName: "IndebtioEvents",
							}),
						}
					: {}),
				// All application data, in the EU jurisdiction. Locally a fixed ID lets
				// `pnpm db:migrate` target the same database that `cf dev` uses.
				DB: bindings.d1(
					production ? { name: "indebtio", jurisdiction: "eu" } : { id: LOCAL_DB_ID },
				),
				// Used by @cloudflare/workers-oauth-provider for grants and tokens.
				OAUTH_KV: bindings.kv(),
				// Public origin of the app. Passkeys are bound to its hostname.
				PUBLIC_URL: bindings.text(production ? "https://indebt.io" : "http://localhost:5173"),
				// The landing page, with the setup steps, docs, privacy policy and terms the app links to.
				SITE_URL: bindings.text("https://indebtio.com"),
				// Shown in the footer, and given to push services as the contact.
				SUPPORT_EMAIL: bindings.text("support@indebt.io"),
				// Optional: Google sign-in is hidden unless this and GOOGLE_CLIENT_SECRET are
				// set. The ID isn't secret. It only works on indebt.io; use your own elsewhere.
				GOOGLE_CLIENT_ID: bindings.text(
					production
						? "623137361675-8logh21k5j6cvmgrff7ettai4v7gauau.apps.googleusercontent.com"
						: "",
				),
				GOOGLE_CLIENT_SECRET: bindings.secret(),
				// /admin, where the operator reviews abuse reports, sits behind Cloudflare
				// Access (application "Indebtio admin"). Neither value is secret. If you host
				// your own copy, use your own, or leave them empty to turn the page off.
				ACCESS_TEAM_DOMAIN: bindings.text(production ? "scalable-dk.cloudflareaccess.com" : ""),
				ACCESS_AUD: bindings.text(
					production ? "227a87312ac88c66f704ef68af115481c0ea71e7e9350597aa388535ff339e52" : "",
				),
				// There is no Access under `cf dev`, so /admin is open there. Never in production.
				ADMIN_OPEN: bindings.text(mode === "development" ? "yes" : ""),
				// Optional: the operator's own user ID. Their devices get a notification when
				// someone reports abuse. Empty or missing means no alert.
				OPERATOR_USER_ID: bindings.secret(),
				// Signs session and short-lived flow cookies. 32+ random characters.
				SESSION_SECRET: bindings.secret(),
				// Signs remembered OAuth consent. 32+ random characters.
				CONSENT_SECRET: bindings.secret(),
				// Encrypts debt page links at rest, so reminders can include them. 32 random
				// bytes, base64url. Rotating it breaks stored links (regenerate_access fixes one).
				LINK_KEY: bindings.secret(),
				// Web Push (VAPID) signing key: a P-256 private key as JWK JSON. The public
				// key is derived from it. Rotating it ends every push subscription.
				VAPID_PRIVATE_JWK: bindings.secret(),
				// Brute-force protection for sign-in endpoints (per IP), and answers on a debt page (per debt).
				AUTH_RATE_LIMIT: bindings.rateLimit({
					namespace: "1001",
					simple: { limit: 20, period: 60 },
				}),
				// REST API requests (per API key).
				API_RATE_LIMIT: bindings.rateLimit({
					namespace: "1003",
					simple: { limit: 60, period: 60 },
				}),
				// Requests from assistants (per user, all their assistants together).
				MCP_RATE_LIMIT: bindings.rateLimit({
					namespace: "1004",
					simple: { limit: 120, period: 60 },
				}),
				// How fast one account can record debts, each with a page to share (per user).
				DEBT_RATE_LIMIT: bindings.rateLimit({
					namespace: "1002",
					simple: { limit: 20, period: 60 },
				}),
			},
		},
	};
});
