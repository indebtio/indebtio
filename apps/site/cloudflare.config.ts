import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "@astrojs/cloudflare/entrypoints/server" with { type: "cf-worker" };

/**
 * indebtio.com: the landing page (and later the docs), built with Astro.
 * Every page is prerendered, so visits are served as static assets.
 */
export default defineConfig(({ mode }) => ({
	worker: {
		name: "indebtio-site",
		compatibilityDate: "2026-12-08",
		compatibilityFlags: ["global_fetch_strictly_public"],
		entrypoint,
		env: {
			ASSETS: bindings.assets(),
		},
		observability: { enabled: true },
		domains: mode === "production" ? ["indebtio.com", "www.indebtio.com"] : undefined,
	},
}));
