/**
 * Fills the reviewers' test account with the sample data that the test cases expect.
 *
 *   INDEBTIO_API_KEY=... node listings/sample-data.mjs [https://indebt.io]
 *
 * Make the key on the test account's /account page. Every run first deletes all debts in
 * that account, so the script only works on an account named "Alex Sample".
 */
const NAME = "Alex Sample";
const base = process.argv[2] ?? "https://indebt.io";
const key = process.env.INDEBTIO_API_KEY;
if (!key) throw new Error("Set INDEBTIO_API_KEY to an API key of the test account.");

async function api(method, path, body) {
	const response = await fetch(`${base}/api/v1${path}`, {
		method,
		headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
		body: body && JSON.stringify(body),
	});
	const answer = await response.json();
	if (!response.ok) throw new Error(`${method} ${path}: ${JSON.stringify(answer)}`);
	return answer;
}

/** The other person's side: types the code on the debt page, then reports a payment. */
async function reportPayment({ link, code }, fields) {
	const post = (path, body, cookie = "") =>
		fetch(link + path, {
			method: "POST",
			redirect: "manual",
			headers: { Origin: base, "Sec-Fetch-Site": "same-origin", Cookie: cookie },
			body: new URLSearchParams(body),
		});
	const unlocked = await post("/code", { code });
	const cookie = unlocked.headers.getSetCookie().map((line) => line.split(";")[0]);
	const reported = await post("/payment", fields, cookie.join("; "));
	if (reported.status !== 303) throw new Error(`Reporting a payment: ${reported.status}`);
}

const account = await api("GET", "/account");
if (account.displayName !== NAME) {
	throw new Error(`This account is named "${account.displayName}", not "${NAME}". Nothing changed.`);
}
await api("PATCH", "/account", { homeCurrency: "EUR", timezone: "Europe/Copenhagen" });
const { debts } = await api("GET", "/debts?status=all");
for (const debt of debts) await api("DELETE", `/debts/${debt.id}`);

const day = (offset) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
const lend = (counterpartyName, amount, note, dates) =>
	api("POST", "/debts", { direction: "owed_to_me", counterpartyName, amount, note, ...dates });

const tickets = await lend("Tom", "250", "Concert tickets", { lentOn: day(-40), dueOn: day(30) });
await api("POST", `/debts/${tickets.debt.id}/payments`, { amount: "100", paidOn: day(-10) });
await lend("Tom", "30", "Taxi", { lentOn: day(-12) });
await lend("Sarah", "600", "Deposit for the flat", { lentOn: day(-90), dueOn: day(-5) });
const dinner = await lend("Emily", "40", "Dinner", { lentOn: day(-6) });
await reportPayment(dinner.share, {
	amount: "25",
	currency: "EUR",
	paidOn: day(-1),
	note: "Bank transfer",
});
await api("POST", "/debts", {
	direction: "owed_by_me",
	counterpartyName: "James",
	amount: "80",
	note: "Groceries",
	dueOn: day(5),
});
console.log("The test account has its sample data: Tom, Sarah, Emily and James.");
