import assert from "node:assert/strict";
import { test } from "node:test";
import { CHECKS, findProblems } from "../src/uptime.ts";

const expected = (url: string) => CHECKS.find((c) => url.endsWith(c.path))!.expect;

test("says nothing when everything answers as it should", async () => {
	const get = async (url: string) => new Response(null, { status: expected(url) });
	assert.deepEqual(await findProblems("https://app.test", { get, retryAfterMs: 0 }), []);
});

test("reports an error and no answer, but not a hiccup", async () => {
	let mcpCalls = 0;
	const get = async (url: string) => {
		if (url.endsWith("/health")) throw new Error("connection refused");
		if (url.endsWith("/d/uptime-check")) return new Response(null, { status: 500 });
		if (url.endsWith("/mcp") && mcpCalls++ === 0) return new Response(null, { status: 503 });
		return new Response(null, { status: expected(url) });
	};
	assert.deepEqual(await findProblems("https://app.test", { get, retryAfterMs: 0 }), [
		"The app answers: expected 200, got no answer (https://app.test/health)",
		"The database answers: expected 404, got 500 (https://app.test/d/uptime-check)",
	]);
	assert.equal(mcpCalls, 2);
});
