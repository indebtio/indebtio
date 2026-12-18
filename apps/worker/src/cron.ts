/**
 * The scheduled job (every 15 minutes, see cloudflare.config.ts): fires due
 * reminders, deletes closed debts whose retention period is over, warns about
 * old debts, fetches exchange rates and retries webhooks. Users are told with push notifications.
 */
import { notifyUser, pushConfig } from "./core/push.ts";
import { runLimitationWarnings } from "./core/limitation.ts";
import { updateRates } from "./core/rates.ts";
import { runDueReminders } from "./core/reminders.ts";
import { runWebhooks } from "./core/webhooks.ts";
import { runRetention } from "./core/retention.ts";

export async function runCron(env: Env, now = new Date()): Promise<void> {
	const config = pushConfig(env);
	const reminders = async () => {
		const due = await runDueReminders(env.DB, now);
		await Promise.all(due.map((d) => notifyUser(env.DB, config, d.userId, d.message)));
		if (due.length) console.log(`reminders: ${due.length} due`);
	};
	const retention = async () => {
		const { deleted, notices } = await runRetention(env.DB, now);
		await Promise.all(notices.map((n) => notifyUser(env.DB, config, n.userId, n.message)));
		if (deleted) console.log(`retention: ${deleted} debts deleted`);
	};
	const limitation = async () => {
		const warnings = await runLimitationWarnings(env.DB, now);
		await Promise.all(warnings.map((w) => notifyUser(env.DB, config, w.userId, w.message)));
	};
	const rates = async () => {
		const saved = await updateRates(env.DB, now);
		if (saved) console.log(`rates: ${saved} saved`);
	};
	const webhooks = async () => {
		// After the reminders, so one that just came due goes out in the same run.
		const sent = await runWebhooks(env.DB, env.LINK_KEY, now);
		if (sent) console.log(`webhooks: ${sent} delivered`);
	};
	// One failing must not stop the others.
	for (const job of await Promise.allSettled([
		reminders().finally(webhooks),
		retention(),
		limitation(),
		rates(),
	])) {
		if (job.status === "rejected") console.error("cron job failed", job.reason);
	}
}
