import path from "node:path";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vite-plus";

export default defineConfig({
	plugins: [
		cloudflareTest(async () => ({
			config: true,
			miniflare: {
				// Fixed test values, so tests never depend on a developer's .dev.vars.
				bindings: {
					SESSION_SECRET: "test-session-secret-0123456789abcdefghij",
					CONSENT_SECRET: "test-consent-secret-0123456789abcdefghij",
					GOOGLE_CLIENT_SECRET: "",
					TEST_MIGRATIONS: await readD1Migrations(path.join(import.meta.dirname, "migrations")),
				},
			},
		})),
	],
	test: {
		setupFiles: ["./test/apply-migrations.ts"],
	},
});
