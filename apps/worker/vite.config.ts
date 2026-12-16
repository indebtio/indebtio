import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite-plus";

export default defineConfig({
	plugins: [cloudflare()],
	// public/brand is a generated copy of packages/brand; keep it byte-identical.
	fmt: { useTabs: true, ignorePatterns: ["public/brand/**"] },
	lint: {
		options: { typeAware: true, typeCheck: true },
	},
});
