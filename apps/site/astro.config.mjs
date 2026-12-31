import { defineConfig } from "astro/config";

import cloudflare from "@astrojs/cloudflare";

export default defineConfig({
  site: "https://indebtio.com",
	devToolbar: { enabled: false },
  adapter: cloudflare(),
	// Scripts stay in files: the security policy in public/_headers blocks inline ones.
	vite: { build: { assetsInlineLimit: 0 } },
});