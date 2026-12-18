import { generateKeyPairSync } from "node:crypto";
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
					GOOGLE_CLIENT_ID: "test-google-client",
					GOOGLE_CLIENT_SECRET: "test-google-secret",
					ACCESS_TEAM_DOMAIN: "test.cloudflareaccess.com",
					ACCESS_AUD: "test-audience",
					ADMIN_OPEN: "",
					OPERATOR_USER_ID: "operator-user",
					LINK_KEY: "dGVzdC1saW5rLWtleS0wMTIzNDU2Nzg5YWJjZGVmZ2g",
					VAPID_PRIVATE_JWK: JSON.stringify(
						generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey.export({
							format: "jwk",
						}),
					),
					TEST_MIGRATIONS: await readD1Migrations(path.join(import.meta.dirname, "migrations")),
				},
			},
		})),
	],
	test: {
		setupFiles: ["./test/apply-migrations.ts"],
	},
});
