/**
 * The scheduled job (every 15 minutes, see cloudflare.config.ts): fires due
 * reminders and tells their users with a push notification.
 */
import { notifyUser, pushConfig } from "./core/push.ts";
import { runDueReminders } from "./core/reminders.ts";

export async function runCron(env: Env, now = new Date()): Promise<void> {
	const due = await runDueReminders(env.DB, now);
	const config = pushConfig(env);
	await Promise.all(due.map((d) => notifyUser(env.DB, config, d.userId, d.message)));
	if (due.length) console.log(`reminders: ${due.length} due`);
}
