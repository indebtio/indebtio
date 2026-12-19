import { handle } from "@astrojs/cloudflare/handler";
import { findProblems } from "./uptime.ts";

const APP = "https://indebt.io";

export default {
	fetch: handle,
	/** Every 15 minutes (cloudflare.config.ts). Emails again on each run until the app is back. */
	async scheduled(_controller, env) {
		const problems = await findProblems(APP);
		if (!problems.length) return;
		console.error("uptime: failed", problems);
		if (!env.ALERT_EMAIL) return;
		// Free on every Cloudflare plan, because the address is verified in the account.
		await env.EMAIL.send({
			from: "alerts@indebt.io",
			to: env.ALERT_EMAIL,
			subject: "Indebtio isn't working",
			text: `${problems.join("\n")}\n\nChecked twice. You'll get this every 15 minutes until it works again.`,
		});
	},
} satisfies ExportedHandler<Env>;
