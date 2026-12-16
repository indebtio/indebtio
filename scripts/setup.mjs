#!/usr/bin/env node
// One-time local setup: creates apps/worker/.dev.vars with random secrets
// (if missing) and applies database migrations to the local database.
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const worker = join(import.meta.dirname, "..", "apps", "worker");
const devVars = join(worker, ".dev.vars");

if (existsSync(devVars)) {
	console.log("✓ apps/worker/.dev.vars already exists, leaving it alone");
} else {
	const secret = () => randomBytes(32).toString("base64url");
	writeFileSync(
		devVars,
		`# Local secrets for cf dev. Never commit this file.\nSESSION_SECRET=${secret()}\nCONSENT_SECRET=${secret()}\n# Optional: set GOOGLE_CLIENT_ID in cloudflare.config.ts and this to enable Google sign-in.\nGOOGLE_CLIENT_SECRET=\n`,
	);
	console.log("✓ Created apps/worker/.dev.vars with random secrets");
}

execFileSync("pnpm", ["--filter", "@indebtio/worker", "db:migrate"], { stdio: "inherit" });
console.log("\n✓ Ready. Run `pnpm dev` and open http://localhost:5173");
