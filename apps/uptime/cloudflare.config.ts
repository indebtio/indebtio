import { bindings, defineConfig, triggers } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

/**
 * The uptime check: a Worker of its own, so it keeps working when the app or
 * the landing page is broken. It has no address, only a cron job.
 */
export default defineConfig(() => ({
	worker: {
		name: "indebtio-uptime",
		compatibilityDate: "2026-12-08",
		compatibilityFlags: ["global_fetch_strictly_public"],
		entrypoint,
		triggers: [triggers.scheduled({ schedule: "*/15 * * * *" })],
		observability: { enabled: true },
		// Nothing to visit: it only has a cron job.
		workersDev: false,
		env: {
			EMAIL: bindings.sendEmail({ allowedSenderAddresses: ["alerts@indebt.io"] }),
			// Who hears about an outage: a verified destination address in the account's
			// Email Routing. A secret only to keep it out of this public repo.
			ALERT_EMAIL: bindings.secret(),
		},
	},
}));
