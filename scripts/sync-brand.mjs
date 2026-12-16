// Copies packages/brand (CSS and fonts) into apps/worker/public/brand, which the
// Worker serves as static files. With --check, fails instead if the copy is stale.
import { cpSync, readFileSync, readdirSync, rmSync, existsSync } from "node:fs";
import { join } from "node:path";

const root = new URL("..", import.meta.url).pathname;
const from = join(root, "packages/brand");
const to = join(root, "apps/worker/public/brand");
const files = ["brand.css", "fonts.css", ...readdirSync(join(from, "fonts")).map((f) => `fonts/${f}`)];

if (process.argv.includes("--check")) {
	const stale = files.filter(
		(f) => !existsSync(join(to, f)) || !readFileSync(join(from, f)).equals(readFileSync(join(to, f))),
	);
	if (stale.length) {
		console.error(`apps/worker/public/brand is out of date (${stale.join(", ")}). Run: pnpm brand`);
		process.exit(1);
	}
} else {
	rmSync(to, { recursive: true, force: true });
	for (const f of files) cpSync(join(from, f), join(to, f));
}
