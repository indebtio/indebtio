import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHmac } from "node:crypto";
import { createServer } from "node:http";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Indebtio, IndebtioError, operations, verifyWebhook } from "../dist/index.js";

/** A stand-in API that remembers requests and gives the next answer. */
const requests = [];
let answer = { status: 200, body: {} };
const server = createServer(async (req, res) => {
	let body = "";
	for await (const chunk of req) body += chunk;
	requests.push({
		method: req.method,
		url: req.url,
		key: req.headers.authorization,
		body: body && JSON.parse(body),
	});
	res.writeHead(answer.status, { "Content-Type": "application/json" });
	res.end(JSON.stringify(answer.body));
});
let baseUrl;
before(async () => {
	await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
	baseUrl = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

const cli = (args, env = { INDEBTIO_API_KEY: "k" }) =>
	new Promise((resolve) => {
		const path = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
		execFile(
			process.execPath,
			[path, ...args],
			{ env: { ...env, INDEBTIO_URL: baseUrl } },
			(error, stdout, stderr) => resolve({ code: error?.code ?? 0, stdout, stderr }),
		);
	});

test("puts input in the path, the query or the body", async () => {
	answer = { status: 200, body: {} };
	const client = new Indebtio({ apiKey: "k", baseUrl });
	await client.recordPayment({ debtId: "a/b", amount: "5" });
	assert.deepEqual(requests.at(-1), {
		method: "POST",
		url: "/api/v1/debts/a%2Fb/payments",
		key: "Bearer k",
		body: { amount: "5" },
	});
	await client.listDebts({ status: "all", currency: undefined });
	assert.equal(requests.at(-1).url, "/api/v1/debts?status=all");
	await assert.rejects(client.getDebt({ debtId: "" }), /debtId is missing/);
});

test("turns a refusal into an error with its code", async () => {
	answer = { status: 422, body: { error: { code: "not_possible", message: "Too much." } } };
	const client = new Indebtio({ apiKey: "k", baseUrl });
	await assert.rejects(client.getAccount(), (error) => {
		assert(error instanceof IndebtioError);
		assert.deepEqual([error.status, error.code, error.message], [422, "not_possible", "Too much."]);
		return true;
	});
});

test("checks webhook signatures", async () => {
	const body = '{"id":"1","type":"reminder.due","data":{"debtId":"d"}}';
	const t = Math.floor(Date.now() / 1000);
	const mac = createHmac("sha256", "whsec_x").update(`${t}.${body}`).digest("hex");
	const header = `t=${t},v1=${mac}`;
	assert.equal((await verifyWebhook("whsec_x", header, body)).type, "reminder.due");
	await assert.rejects(verifyWebhook("whsec_y", header, body), /doesn't match/);
	await assert.rejects(verifyWebhook("whsec_x", header, `${body} `), /doesn't match/);
	await assert.rejects(verifyWebhook("whsec_x", header, body, Date.now() + 600_000), /too old/);
	await assert.rejects(verifyWebhook("whsec_x", null, body), /missing/);
});

test("the command line reads arguments and flags", async () => {
	answer = { status: 200, body: { ok: true } };
	assert.equal((await cli(["debts", "add", "Tom", "200", "EUR", "--note", "Tickets"])).code, 0);
	assert.deepEqual(requests.at(-1).body, {
		direction: "owed_to_me",
		counterpartyName: "Tom",
		amount: "200",
		currency: "EUR",
		note: "Tickets",
	});
	await cli(["account", "update", "--retentionMonths=36"]);
	assert.deepEqual(requests.at(-1).body, { retentionMonths: 36 });
	await cli(["debts", "update", "d1", "--dueOn", "null", "--addAmount", '{"amount":"5"}']);
	assert.deepEqual(requests.at(-1).body, { dueOn: null, addAmount: { amount: "5" } });
	await cli(["reminders", "update", "r1", "--cancel"]);
	assert.deepEqual(requests.at(-1).body, { cancel: true });
	await cli(["bills", "split", "120", "Tom, Grace=10", "EUR"]);
	assert.deepEqual(requests.at(-1).body, {
		total: "120",
		people: [{ name: "Tom" }, { name: "Grace", amount: "10" }],
		currency: "EUR",
	});
	await cli(["bills", "split", "60", '[{"name":"Tom, Jr."}]']);
	assert.deepEqual(requests.at(-1).body.people, [{ name: "Tom, Jr." }]);
	await cli(["people", "pay", "Tom Walsh", "100"]);
	assert.equal(requests.at(-1).url, "/api/v1/people/Tom%20Walsh/payments");
	assert.deepEqual(requests.at(-1).body, { amount: "100" });
});

test("the command line has a command for every operation", async () => {
	const { stdout } = await cli(["--help"]);
	for (const [id, { summary }] of Object.entries(operations)) assert(stdout.includes(summary), id);
});

test("the command line explains mistakes and never prints control characters", async () => {
	const count = requests.length;
	assert.match((await cli(["debts", "add", "Tom", "5", "--nope", "x"])).stderr, /no option --nope/);
	assert.match((await cli(["debts", "list"], {})).stderr, /INDEBTIO_API_KEY/);
	assert.equal((await cli(["nonsense"])).code, 2);
	assert.match((await cli(["debts", "add", "--help"])).stdout, /<counterpartyName> <amount>/);
	assert.equal(requests.length, count);
	const debt = { direction: "owed_to_me", balanceText: "EUR 5.00", status: "open", id: "d1" };
	answer = { status: 200, body: { debts: [{ ...debt, counterpartyName: "To\u001b[2Jm" }] } };
	const { stdout } = await cli(["debts", "list"]);
	assert.match(stdout, /owes you\s+EUR 5\.00/);
	assert(!stdout.includes("\u001b"));
});
