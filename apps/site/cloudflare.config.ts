import { bindings, defineConfig, triggers } from "cf/config";
import * as entrypoint from "./src/worker.ts" with { type: "cf-worker" };

/**
 * indebtio.com: the landing page and docs, built with Astro. Every page is
 * prerendered, so visits are served as static assets. The Worker itself only
 * runs the uptime check of the app (src/uptime.ts).
 */
export default defineConfig(({ mode }) => ({
	worker: {
		name: "indebtio-site",
		compatibilityDate: "2026-12-08",
		compatibilityFlags: ["global_fetch_strictly_public"],
		entrypoint,
		env: {
			ASSETS: bindings.assets(),
			EMAIL: bindings.sendEmail({ allowedSenderAddresses: ["alerts@indebt.io"] }),
			// Who hears about an outage: a verified destination address in the account's
			// Email Routing. A secret only to keep it out of this public repo.
			ALERT_EMAIL: bindings.secret(),
		},
		triggers: [triggers.scheduled({ schedule: "*/15 * * * *" })],
		observability: { enabled: true },
		domains: mode === "production" ? ["indebtio.com", "www.indebtio.com"] : undefined,
	},
}));
