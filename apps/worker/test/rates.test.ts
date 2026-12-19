import { env } from "cloudflare:workers";
import { beforeAll, expect, it } from "vite-plus/test";
import { addInterval, today } from "../src/core/dates.ts";
import { convertMinor, parseRates, ratesOn, saveRates, updateRates } from "../src/core/rates.ts";
import { callTool, connectSession, toolError } from "./helpers.ts";

const now = today("UTC");
const daily = (date: string) => `<?xml version="1.0" encoding="UTF-8"?>
<gesmes:Envelope><gesmes:subject>Reference rates</gesmes:subject><Cube>
	<Cube time='${date}'>
		<Cube currency='USD' rate='1.25'/>
		<Cube currency='JPY' rate='160'/>
		<Cube currency='DKK' rate='7.5'/>
	</Cube></Cube></gesmes:Envelope>`;

beforeAll(() => saveRates(env.DB, parseRates(daily(now))));

it("reads both of the ECB's formats", () => {
	expect(parseRates(daily("2026-12-18"))[2]).toEqual({
		date: "2026-12-18",
		currency: "DKK",
		rate: 7.5,
	});
	const history = `<Cube><Cube time="2026-12-18"><Cube currency="USD" rate="1.07"/></Cube><Cube time="2026-12-17"><Cube currency="USD" rate="1.08"/></Cube></Cube>`;
	expect(parseRates(history).map((r) => [r.date, r.rate])).toEqual([
		["2026-12-18", 1.07],
		["2026-12-17", 1.08],
	]);
	expect(parseRates("<html>Down for maintenance</html>")).toEqual([]);
});

it("converts between currencies with different decimals", () => {
	const rates = new Map([
		["EUR", 1],
		["USD", 1.25],
		["JPY", 160],
	]);
	expect(convertMinor(1000, "EUR", "JPY", rates)?.minor).toBe(1600);
	expect(convertMinor(1600, "JPY", "USD", rates)?.minor).toBe(1250);
	expect(convertMinor(1000, "EUR", "KWD", rates)).toBeNull();
});

it("uses the last working day's rates, but none older than a week", async () => {
	await saveRates(env.DB, parseRates(daily("2020-01-03")));
	expect((await ratesOn(env.DB, "2020-01-05"))?.date).toBe("2020-01-03");
	expect(await ratesOn(env.DB, "2020-01-20")).toBeNull();
	expect(await ratesOn(env.DB, "2020-01-02")).toBeNull();
});

it("fetches only when new rates can be out, and catches up after a gap", async () => {
	const asked: string[] = [];
	const get = (async (url: string) => {
		asked.push(url);
		return new Response(daily(now));
	}) as unknown as typeof fetch;
	// The same day again: nothing to fetch.
	expect(await updateRates(env.DB, new Date(`${now}T15:00:00Z`), get)).toBe(0);
	// Find a Wednesday well after the stored rates.
	let day = addInterval(now, "day", 10);
	while (new Date(`${day}T00:00:00Z`).getUTCDay() !== 3) day = addInterval(day, "day", 1);
	expect(await updateRates(env.DB, new Date(`${day}T09:00:00Z`), get)).toBe(0);
	expect(await updateRates(env.DB, new Date(`${day}T15:30:00Z`), get)).toBe(0);
	expect(asked).toEqual([]);
	expect(await updateRates(env.DB, new Date(`${day}T15:00:00Z`), get)).toBe(3);
	expect(asked[0]).toContain("hist-90d");
	const down = (async () => new Response("", { status: 503 })) as unknown as typeof fetch;
	await expect(updateRates(env.DB, new Date(`${day}T15:00:00Z`), down)).rejects.toThrow("503");
});

it("records payments in another currency and totals in the home currency", async () => {
	const { token } = await connectSession("Emma", ["read", "write"]);
	await callTool(token, "update_account", {
		homeCurrency: "EUR",
		country: "IE",
		timezone: "Europe/Dublin",
	});
	await callTool(token, "create_debt", {
		direction: "owed_to_me",
		counterpartyName: "Tom",
		amount: "750",
		currency: "DKK",
	});
	const paid = await callTool(token, "record_payment", {
		person: "Tom",
		amount: "20",
		currency: "EUR",
	});
	expect(paid.payment).toMatchObject({
		amount: { amount: "20.00", currency: "EUR" },
		countsAs: { amount: "150.00", currency: "DKK" },
		exchangeRate: 7.5,
	});
	expect(paid.debt.balance).toMatchObject({ amount: "600.00", currency: "DKK" });

	const agreed = await callTool(token, "record_payment", {
		person: "Tom",
		amount: "10",
		currency: "EUR",
		countsAs: "100",
	});
	expect(agreed.debt.balance).toMatchObject({ amount: "500.00" });

	expect(
		await toolError(token, "record_payment", { person: "Tom", amount: "100", currency: "EUR" }),
	).toContain("more than what's left to pay");
	expect(
		await toolError(token, "record_payment", { person: "Tom", amount: "1", currency: "KWD" }),
	).toContain("no exchange rate between KWD and DKK");
	expect(
		await toolError(token, "record_payment", { person: "Tom", amount: "1", currency: "QQQ" }),
	).toContain("ISO 4217");

	await callTool(token, "create_debt", {
		direction: "owed_by_me",
		counterpartyName: "Aisha",
		amount: "5",
		currency: "KWD",
	});
	const briefing = await callTool(token, "get_briefing");
	expect(briefing.homeEstimate).toMatchObject({
		currency: "EUR",
		owedToMe: "66.67",
		leftOut: ["KWD"],
	});
	const { debts } = await callTool(token, "list_debts", {});
	const tom = debts.find((d: { counterpartyName: string }) => d.counterpartyName === "Tom");
	expect(tom.homeBalance).toMatchObject({ amount: "66.67", currency: "EUR" });
});
