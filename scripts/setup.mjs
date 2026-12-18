#!/usr/bin/env node
// One-time local setup: creates apps/worker/.dev.vars with random secrets
// (if missing) and applies database migrations to the local database.
import { execFileSync } from "node:child_process";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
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

// Secrets added after the first release: append any that an older .dev.vars lacks.
const vars = readFileSync(devVars, "utf8");
const added = [];
if (!/^LINK_KEY=/m.test(vars)) added.push(`LINK_KEY=${randomBytes(32).toString("base64url")}`);
if (!/^VAPID_PRIVATE_JWK=/m.test(vars)) {
	const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
	added.push(`VAPID_PRIVATE_JWK=${JSON.stringify(privateKey.export({ format: "jwk" }))}`);
}
if (!/^OPERATOR_USER_ID=/m.test(vars)) added.push("OPERATOR_USER_ID=");
if (added.length) {
	appendFileSync(devVars, `${vars.endsWith("\n") ? "" : "\n"}${added.join("\n")}\n`);
	console.log(`✓ Added ${added.map((line) => line.split("=")[0]).join(", ")} to apps/worker/.dev.vars`);
}

execFileSync("pnpm", ["--filter", "@indebtio/worker", "db:migrate"], { stdio: "inherit" });
console.log("\n✓ Ready. Run `pnpm dev` and open http://localhost:5173");
