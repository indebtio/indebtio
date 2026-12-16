import { defineConfig } from "astro/config";

import cloudflare from "@astrojs/cloudflare";

export default defineConfig({
  site: "https://indebtio.com",
	devToolbar: { enabled: false },
  adapter: cloudflare(),
});