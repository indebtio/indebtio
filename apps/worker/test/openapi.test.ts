import { expect, it } from "vite-plus/test";
import { openApi } from "../src/api/openapi.ts";

// The SDK and the docs are made from this file. If it changed on purpose:
//   pnpm --filter @indebtio/worker exec vp test test/openapi.test.ts -u
//   pnpm --filter @indebtio/sdk generate
it("matches the copy the SDK and the docs are made from", async () => {
	const text = `${JSON.stringify(openApi("https://indebt.io"), null, "\t")}\n`;
	await expect(text).toMatchFileSnapshot("../../../packages/sdk/openapi.json");
});
