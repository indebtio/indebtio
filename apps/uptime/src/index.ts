import { findProblems } from "./uptime.ts";

export default {
  /** Every 15 minutes (cloudflare.config.ts). Emails again on each run until all is well. */
  async scheduled(_controller, env) {
    const problems = await findProblems();
    if (!problems.length) {
      console.log("uptime: all is well");
      return;
    }
    console.error("uptime: failed", problems);
    // Free on every Cloudflare plan, because the address is verified in the account.
    await env.EMAIL.send({
      from: "alerts@indebt.io",
      to: env.ALERT_EMAIL,
      subject: "Indebtio isn't working",
      text: `${problems.join("\n")}\n\nChecked twice. You'll get this every 15 minutes until it works again.`,
    });
  },
} satisfies ExportedHandler<Env>;
