import { expect, it } from "vite-plus/test";
import { authorize, callTool, connectSession, exchange } from "./helpers.ts";

it("offers changes even when the assistant asks only to read, as MCP clients do", async () => {
	// connectSession approves with the boxes ticked by default (read and write).
	const { token } = await connectSession("Swaleha's friend", ["read", "write"], "read");
	const created = await callTool(token, "create_debt", {
		direction: "owed_to_me",
		counterpartyName: "Swaleha",
		amount: "300",
		currency: "DKK",
	});
	expect(created.debt.counterpartyName).toBe("Swaleha");
});

it("asks again after a read-only approval, instead of silently staying read-only", async () => {
	const { browser, clientId } = await connectSession("Reader", ["read"], "read");

	// Reconnecting: the remembered read-only approval doesn't cover changes, so the page shows.
	const again = await authorize(browser, clientId, "read");
	expect(again.response.status).toBe(200);
	const html = await again.response.text();
	expect(html).toContain('name="scope" value="write" checked');
	const handle = html.match(/name="handle" value="([^"]+)"/)![1]!;
	const approve = await browser.fetch("/authorize", {
		method: "POST",
		body: new URLSearchParams([
			["handle", handle],
			["decision", "approve"],
			["scope", "read"],
			["scope", "write"],
		]),
	});
	const { scope } = await exchange(clientId, approve.headers.get("Location")!, again.verifier);
	expect(scope.split(" ").sort()).toEqual(["read", "write"]);

	// Now remembered with changes allowed: the next connection skips the page and keeps write.
	const third = await authorize(browser, clientId, "read");
	expect(third.response.status).toBe(302);
	const granted = await exchange(clientId, third.response.headers.get("Location")!, third.verifier);
	expect(granted.scope.split(" ").sort()).toEqual(["read", "write"]);
});
