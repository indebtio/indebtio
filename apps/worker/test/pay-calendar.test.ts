/** How to pay on the debt page, the private calendar, and the card inside a chat. */
import { env } from "cloudflare:workers";
import { expect, it } from "vite-plus/test";
import { parseIban, parsePayDetails, sepaQr } from "../src/core/pay.ts";
import { Browser, callTool, connectSession, mcp } from "./helpers.ts";

const IBAN = "DK5000400440116243";
const form = (body: Record<string, string>) => ({
	method: "POST",
	body: new URLSearchParams(body),
});
const details = (change: Record<string, string>) => ({
	name: "",
	iban: "",
	link: "",
	note: "",
	...change,
});

it("checks an IBAN and where a payment link leads", () => {
	expect(parseIban("dk50 0040 0440 1162 43")).toBe(IBAN);
	for (const bad of ["DK5000400440116244", "DK50", "hello", "5000400440116243"]) {
		expect(() => parseIban(bad), bad).toThrow("IBAN");
	}
	expect(parsePayDetails(details({ link: "paypal.me/maja" })).link).toBe("https://paypal.me/maja");
	expect(parsePayDetails(details({ link: "https://qr.mobilepay.dk/box/1" })).link).toContain("qr.");
	for (const bad of [
		"https://paypal.me.evil.example/maja",
		"https://evilpaypal.me/maja",
		"http://paypal.me/maja",
		"https://paypal.me:8443/x",
		"https://paypal.me@evil.example/",
		"javascript:alert(1)",
	]) {
		expect(() => parsePayDetails(details({ link: bad })), bad).toThrow("Payment links");
	}
	expect(() => parsePayDetails(details({ iban: IBAN }))).toThrow("name on the bank account");
});

it("makes a SEPA code for euro only", () => {
	const pay = { name: "Maja Berg", iban: IBAN, link: null, note: null };
	expect(sepaQr(pay, 4050, "EUR", "Concert\ntickets")!.split("\n")).toEqual([
		"BCD",
		"002",
		"1",
		"SCT",
		"",
		"Maja Berg",
		IBAN,
		"EUR40.50",
		"",
		"",
		"Concert tickets",
	]);
	expect(sepaQr(pay, 4050, "DKK", "x")).toBeNull();
	expect(sepaQr({ ...pay, iban: null }, 4050, "EUR", "x")).toBeNull();
});

it("shows how to pay only after the code, and only the user can set it", async () => {
	const { browser, token } = await connectSession("Maja", ["read", "write"]);
	const { debt, share } = await callTool(token, "create_debt", {
		direction: "owed_to_me",
		counterpartyName: "Tom",
		amount: "40",
		currency: "EUR",
	});
	expect((await callTool(token, "get_account")).paymentDetailsSet).toBe(false);
	const bad = await browser.fetch("/account/pay", form(details({ iban: "DK51", name: "Maja" })));
	expect(bad.status).toBe(400);
	expect(await bad.text()).toContain("DK51");
	const saved = await browser.fetch(
		"/account/pay",
		form(details({ iban: IBAN, name: "Maja <b>Berg</b>", link: "https://paypal.me/maja" })),
	);
	expect(saved.headers.get("Location")).toBe("/account?done=pay");
	expect(await (await browser.fetch("/account")).text()).toContain("…6243");
	// The assistant learns that it's set, never what it is.
	const account = await callTool(token, "get_account");
	expect(account.paymentDetailsSet).toBe(true);
	expect(
		JSON.stringify([account, await callTool(token, "get_debt", { debtId: debt.id })]),
	).not.toMatch(/6243|paypal/);

	const tom = new Browser();
	const path = new URL(share.link).pathname;
	const locked = await (await tom.fetch(path)).text();
	expect(locked).toContain("or see how to pay");
	expect(locked).not.toMatch(/6243|paypal/);
	await tom.fetch(`${path}/code`, form({ code: share.code }));
	const open = await (await tom.fetch(path)).text();
	expect(open).toContain("DK50 0040 0440 1162 43");
	expect(open).toContain("Maja &lt;b&gt;Berg&lt;/b&gt;");
	expect(open).toContain('href="https://paypal.me/maja"');
	expect(open).toContain("QR code for a bank transfer of EUR 40.00");

	await env.DB.prepare("UPDATE sessions SET created_at = '2026-01-01T00:00:00.000Z'").run();
	const old = await browser.fetch("/account/pay");
	expect(old.headers.get("Location")).toContain("/login?confirm=1");
	expect(
		(await browser.fetch("/account/pay", form(details({})))).headers.get("Location"),
	).toContain("/login?confirm=1");
	expect((await new Browser().fetch("/account/pay")).status).toBe(302);
});

it("gives a calendar at a private address, until it's turned off", async () => {
	const { browser, token, userId } = await connectSession("Maja", ["read", "write"]);
	await callTool(token, "update_account", { timezone: "Europe/Copenhagen" });
	const { debt } = await callTool(token, "create_debt", {
		direction: "owed_to_me",
		counterpartyName: "Tom; Walsh, a name so long that its line has to be folded",
		amount: "40",
		currency: "EUR",
		dueOn: "2099-03-01",
	});
	await callTool(token, "schedule_reminder", {
		debtId: debt.id,
		message: "Hi {link}",
		on: "2099-02-20",
	});
	const page = await (await browser.fetch("/account/calendar", form({}))).text();
	const address = /http[^<]+\/c\/[\w-]+\.ics/.exec(page)![0];
	const hash = env.DB.prepare("SELECT calendar_hash AS h FROM users WHERE id = ?").bind(userId);
	expect(address).not.toContain(await hash.first<string>("h"));

	const path = new URL(address).pathname;
	const feed = await new Browser().fetch(path);
	expect(feed.headers.get("Content-Type")).toBe("text/calendar; charset=utf-8");
	const text = await feed.text();
	expect(text.split("\r\n").every((line) => new TextEncoder().encode(line).length <= 75)).toBe(
		true,
	);
	const lines = text.replaceAll("\r\n ", "").split("\r\n");
	expect(lines).toContain("DTSTART;VALUE=DATE:20990301");
	expect(lines).toContain("DTEND;VALUE=DATE:20990302");
	expect(lines).toContain("DTSTART:20990220T080000Z");
	expect(text.replaceAll("\r\n ", "")).toContain("SUMMARY:Tom\\; Walsh\\, a name");

	const second = await (await browser.fetch("/account/calendar", form({}))).text();
	expect((await new Browser().fetch(path)).status).toBe(404);
	const newPath = new URL(/http[^<]+\/c\/[\w-]+\.ics/.exec(second)![0]).pathname;
	expect((await new Browser().fetch(newPath)).status).toBe(200);
	await browser.fetch("/account/calendar/remove", form({}));
	expect((await new Browser().fetch(newPath)).status).toBe(404);
});

it("offers its card to chat apps that can show one", async () => {
	const { token } = await connectSession("Maja", ["read"]);
	const call = async (method: string, params = {}) =>
		(await mcp(token, { jsonrpc: "2.0", id: 1, method, params })).result;
	const { tools } = await call("tools/list");
	const withCard = tools.filter((t: any) => t._meta?.ui?.resourceUri);
	expect(withCard.map((t: any) => t.name).sort()).toEqual([
		"create_debt",
		"get_briefing",
		"get_person",
		"split_bill",
	]);
	const uri = withCard[0]._meta.ui.resourceUri;
	expect((await call("resources/list")).resources[0].uri).toBe(uri);
	const { contents } = await call("resources/read", { uri });
	expect(contents[0].mimeType).toBe("text/html;profile=mcp-app");
	// People's names and notes only ever go in as text.
	expect(contents[0].text).not.toMatch(/innerHTML|insertAdjacentHTML|document\.write/);
	for (const tool of tools) {
		expect(tool.title, tool.name).toBeTruthy();
		for (const hint of ["readOnlyHint", "destructiveHint", "openWorldHint"]) {
			expect(typeof tool.annotations[hint], tool.name).toBe("boolean");
		}
	}
});
