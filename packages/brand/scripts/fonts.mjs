// Copies the IBM Plex font files Indebtio uses (OFL-1.1) from @fontsource into fonts/.
import { copyFileSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);
const out = new URL("../fonts/", import.meta.url).pathname;
mkdirSync(out, { recursive: true });
const wanted = {
	"ibm-plex-sans": [400, 500, 600],
	"ibm-plex-mono": [400, 500],
};
for (const [family, weights] of Object.entries(wanted)) {
	const dir = join(dirname(require.resolve(`@fontsource/${family}/package.json`)), "files");
	for (const weight of weights) {
		for (const subset of ["latin", "latin-ext"]) {
			const file = `${family}-${subset}-${weight}-normal.woff2`;
			copyFileSync(join(dir, file), join(out, file));
		}
	}
}
copyFileSync(
	join(dirname(require.resolve("@fontsource/ibm-plex-sans/package.json")), "LICENSE"),
	join(out, "LICENSE-IBM-Plex.txt"),
);
