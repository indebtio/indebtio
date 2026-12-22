import { expect, it } from "vite-plus/test";
import { Browser, callTool, connect } from "./helpers.ts";

async function setUp() {
	const token = await connect("Maja", ["read", "write"]);
	await callTool(token, "update_account", {
		homeCurrency: "EUR",
		timezone: "Europe/Dublin",
	});
	const created = await callTool(token, "create_debt", {
		direction: "owed_to_me",
		counterpartyName: "Tom",
		amount: "200",
		lentOn: "2026-12-01",
		note: "Concert tickets",
	});
	const path = new URL(created.share.link).pathname;
	return { token, debtId: created.debt.id as string, path, code: created.share.code as string };
}

function form(fields: Record<string, string>) {
	return { method: "POST", body: new URLSearchParams(fields) };
}

it("shows the debt to anyone with the link, without contact details or indexing", async () => {
	const { path } = await setUp();
	const response = await new Browser().fetch(path);
	expect(response.status).toBe(200);
	expect(response.headers.get("X-Robots-Tag")).toContain("noindex");
	const html = await response.text();
	expect(html).toContain("A note from Maja");
	expect(html).toContain("Concert tickets");
	expect(html).toMatch(/EUR\s200.00/);
	expect(html).toContain("enter the 6-digit code");
	expect(html).not.toContain("I&#39;ve paid");
});

it("gives a long note its own paragraph, so it isn't cut off beside the amount", async () => {
	const { token, debtId, path } = await setUp();
	const note = "Concert tickets, the train there and back, and dinner for four on Saturday evening";
	await callTool(token, "update_debt", { debtId, note });
	const html = await (await new Browser().fetch(path)).text();
	expect(html).toContain(`<p class="debt-note">${note}</p>`);
	expect(html).toContain('<span class="ledger-name">Money lent</span>');
});

it("shows a neutral page for unknown links", async () => {
	const response = await new Browser().fetch("/d/AAAAAAAAAAAAAAAAAAAAAA");
	expect(response.status).toBe(404);
	expect(await response.text()).toContain("This page doesn&#39;t exist");
});

it("locks answering after five wrong codes", async () => {
	const { path, code } = await setUp();
	const browser = new Browser();
	const wrong = code === "000 000" ? "111111" : "000000";
	for (let i = 4; i >= 1; i--) {
		const response = await browser.fetch(`${path}/code`, form({ code: wrong }));
		expect(response.status).toBe(400);
		expect(await response.text()).toContain(`${i} ${i === 1 ? "try" : "tries"} left`);
	}
	const locked = await browser.fetch(`${path}/code`, form({ code: wrong }));
	expect(await locked.text()).toContain("paused for an hour");
	// Even the right code is refused while locked.
	const right = await browser.fetch(`${path}/code`, form({ code }));
	expect(right.status).toBe(400);
});

it("refuses answers without the code", async () => {
	const { path } = await setUp();
	const response = await new Browser().fetch(`${path}/message`, form({ message: "Hi" }));
	expect(response.status).toBe(303);
	expect(response.headers.get("Location")).toContain("#answer");
});

it("lets the debtor answer, and the creditor sees it in the briefing", async () => {
	const { token, debtId, path, code } = await setUp();
	const browser = new Browser();
	const unlocked = await browser.fetch(`${path}/code`, form({ code: code.replace(" ", "") }));
	expect(unlocked.status).toBe(303);
	const page = await (await browser.fetch(path)).text();
	expect(page).toContain("I&#39;ve paid");

	const bad = await browser.fetch(`${path}/payment`, form({ amount: "500", paidOn: "2026-12-10" }));
	expect(bad.status).toBe(400);
	expect(await bad.text()).toContain("more than what");

	for (const [action, fields] of [
		["acknowledge", { fullName: "Tom Walsh", confirm: "yes", balance: "20000" }],
		["payment", { amount: "50", paidOn: "2026-12-10", note: "Bank transfer" }],
		["plan", { installment: "50", interval: "monthly", startOn: "2099-01-01" }],
		["message", { message: "I'll pay the rest monthly." }],
	] as const) {
		const response = await browser.fetch(`${path}/${action}`, form(fields));
		expect(response.status, action).toBe(303);
		expect(response.headers.get("Location")).toBe(`${path}?done=${action}`);
	}

	const briefing = await callTool(token, "get_briefing");
	expect(briefing.news.map((n: { type: string }) => n.type)).toEqual([
		"acknowledged",
		"payment_reported",
		"plan_proposed",
	]);
	expect(briefing.newMessages.map((m: { text: string }) => m.text)).toContain(
		"I'll pay the rest monthly.",
	);
	// Decisions only the user can make come first.
	expect(briefing.nextSteps[0]).toContain("respond_to_payment");
	expect(briefing.nextSteps[1]).toContain("suggested paying");
	expect(briefing.nextSteps.join(" ")).toContain("new messages (Tom)");
	const [payment] = briefing.paymentsToConfirm;
	expect(payment.amount).toEqual({ amount: "50.00", currency: "EUR" });
	expect(briefing.plansToAnswer).toHaveLength(1);
	// The next briefing only has what's new since this one.
	expect((await callTool(token, "get_briefing")).news).toEqual([]);

	const detail = await callTool(token, "get_debt", { person: "Tom" });
	expect(detail.nextSteps[0]).toContain(`paymentId ${payment.id}`);
	// With one payment waiting, the person's name is enough.
	const confirmed = await callTool(token, "respond_to_payment", {
		person: "Tom",
		decision: "confirm",
	});
	expect(confirmed.debt.balance.amount).toBe("150.00");
	await callTool(token, "reply_to_debtor", {
		debtId,
		plan: "accept",
		planId: briefing.plansToAnswer[0].planId,
		message: "Monthly is fine, thanks.",
	});

	const after = await (await browser.fetch(path)).text();
	expect(after).toContain("Left to pay");
	expect(after).toContain("Monthly is fine, thanks.");
	expect(after).toContain("Maja accepted the payment plan");
	const planned = await callTool(token, "get_debt", { debtId });
	expect(planned.plan.installments).toHaveLength(3);
	expect(planned.plan.installments.every((i: { status: string }) => i.status === "due")).toBe(true);
});

it("pauses on a dispute until the creditor resolves it", async () => {
	const { token, debtId, path, code } = await setUp();
	const browser = new Browser();
	await browser.fetch(`${path}/code`, form({ code }));
	const response = await browser.fetch(`${path}/dispute`, form({ reason: "It was 150, not 200." }));
	expect(response.status).toBe(303);
	expect((await callTool(token, "get_debt", { debtId })).status).toBe("disputed");
	const resolved = await callTool(token, "reply_to_debtor", {
		debtId,
		resolveDispute: true,
		message: "You're right, I've corrected it.",
	});
	expect(resolved.debt.status).toBe("open");
});

it("stops the old link and code after regenerating access", async () => {
	const { token, debtId, path, code } = await setUp();
	const browser = new Browser();
	await browser.fetch(`${path}/code`, form({ code }));
	const { share } = await callTool(token, "regenerate_access", { debtId });
	expect((await browser.fetch(path)).status).toBe(404);
	const fresh = new URL(share.link).pathname;
	// The old unlock doesn't carry over to the new link.
	const page = await (await browser.fetch(fresh)).text();
	expect(page).toContain("enter the 6-digit code");
});

async function unlock(path: string, code: string) {
	const browser = new Browser();
	await browser.fetch(`${path}/code`, form({ code }));
	return browser;
}

it("reads a decimal comma, and records a payment sent twice once", async () => {
	const { token, debtId, path, code } = await setUp();
	const browser = await unlock(path, code);
	const send = (note = "") => browser.fetch(`${path}/payment`, form({ amount: "12,50", note }));
	const [one, two] = await Promise.all([send(), send()]);
	expect([one.status, two.status].sort((a, b) => a - b)).toEqual([303, 400]);
	const refused = one.status === 400 ? one : two;
	expect(await refused.text()).toContain("You reported this payment a moment ago");
	// A note tells a real second payment apart.
	expect((await send("The second one")).status).toBe(303);
	const { payments } = await callTool(token, "get_debt", { debtId });
	expect(payments.map((p: { amount: { amount: string } }) => p.amount.amount)).toEqual([
		"12.50",
		"12.50",
	]);
});

it("limits how fast answers can be sent, but still takes an abuse report", async () => {
	const { path, code } = await setUp();
	const browser = await unlock(path, code);
	const statuses = [];
	for (let i = 0; i < 25; i++) {
		statuses.push((await browser.fetch(`${path}/message`, form({ message: `Hi ${i}` }))).status);
	}
	expect(statuses[0]).toBe(303);
	expect(statuses.at(-1)).toBe(429);
	expect((await browser.fetch(`${path}/abuse`, form({ reason: "Rude" }))).status).toBe(303);
});

it("takes an abuse report without the code, a few a day, and nothing else", async () => {
	const { token, debtId, path } = await setUp();
	const browser = new Browser();
	expect(await (await browser.fetch(path)).text()).toContain("Write a report");
	for (let i = 0; i < 5; i++) {
		const response = await browser.fetch(`${path}/abuse`, form({ reason: "Threats" }));
		expect(response.headers.get("Location")).toBe(`${path}?done=abuse`);
	}
	expect((await browser.fetch(`${path}/abuse`, form({ reason: "Threats" }))).status).toBe(429);
	const message = await browser.fetch(`${path}/message`, form({ message: "Hi" }));
	expect(message.headers.get("Location")).toBe(`${path}#answer`);
	const { messages } = await callTool(token, "get_debt", { debtId });
	expect(messages).toEqual([]);
});
