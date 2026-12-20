/**
 * Fills the local database with a sample account (`pnpm seed`), and prints how to
 * sign in and open its debt pages. Running it again replaces the sample account and
 * leaves others alone.
 *
 * The app's own code makes the data, so it follows the same rules. It runs on an empty
 * in-memory copy of the database, and what it writes there is then repeated on the local one.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { parseEnv } from "node:util";
import { addInterval, today } from "../src/core/dates.ts";
import { createDebt, getDebt, type CreateDebtInput } from "../src/core/debts.ts";
import { recordPayment, reportPayment } from "../src/core/payments.ts";
import { scheduleReminder } from "../src/core/reminders.ts";
import { debtorMessage, dispute, proposePlan } from "../src/core/thread.ts";
import { createUser, regenerateRecoveryCodes, updateUser } from "../src/db/users.ts";

const USER_ID = "sample-account";
// The same as LOCAL_DB_ID in cloudflare.config.ts, which Node can't import.
const LOCAL_DB_ID = "00000000-0000-4000-8000-000000000001";

const root = join(import.meta.dirname, "..");
const devVars = join(root, ".dev.vars");
const { LINK_KEY } = existsSync(devVars) ? parseEnv(readFileSync(devVars, "utf8")) : {};
if (!LINK_KEY) {
	console.error("Run `pnpm setup` first.");
	process.exit(1);
}
const links = { baseUrl: "http://localhost:5173", key: LINK_KEY };

const memory = new DatabaseSync(":memory:");
const migrations = join(root, "migrations");
for (const file of readdirSync(migrations).sort()) {
	memory.exec(readFileSync(join(migrations, file), "utf8"));
}

/** Every write so far, with its values filled in. */
const writes: string[] = [];

/** The parts of D1 that the app uses, on the in-memory database. */
function prepare(sql: string, values: SQLInputValue[] = []) {
	const run = () => {
		const statement = memory.prepare(sql);
		const results = statement.all(...values);
		// Nobody reads the results of the repeated writes, and D1 can't run several with RETURNING at once.
		if (!/^\s*SELECT\b/i.test(sql)) {
			writes.push(statement.expandedSQL.replace(/\sRETURNING [\w*, ]+$/, ""));
		}
		const { changes } = memory.prepare("SELECT changes() AS changes").get()!;
		return { results, meta: { changes } };
	};
	return {
		bind: (...bound: SQLInputValue[]) => prepare(sql, bound),
		all: async () => run(),
		run: async () => run(),
		first: async () => run().results[0] ?? null,
		now: run,
	};
}
const db = {
	prepare,
	batch: async (statements: ReturnType<typeof prepare>[]) => statements.map((s) => s.now()),
} as unknown as D1Database;

await createUser(db, "Alex Sample", USER_ID);
const user = (await updateUser(db, USER_ID, {
	home_currency: "EUR",
	timezone: "Europe/Copenhagen",
}))!;
const day = today(user.timezone);
const daysFromNow = (count: number) => addInterval(day, "day", count);

const pages: string[] = [];
const add = async (about: string, input: CreateDebtInput) => {
	const { debt, access } = await createDebt(db, user, input, links);
	if (access) pages.push(`  ${about}\n    ${access.url}  code ${access.code}`);
	return debt;
};
const owedToMe = (counterpartyName: string, amount: string, more: Partial<CreateDebtInput>) =>
	({ direction: "owed_to_me", counterpartyName, amount, ...more }) as const;

const tom = await add(
	"Tom: partly paid, with a monthly reminder",
	owedToMe("Tom", "250", {
		lentOn: daysFromNow(-40),
		dueOn: daysFromNow(30),
		note: "Concert tickets",
	}),
);
await recordPayment(db, user, tom.id, { amount: "100", paidOn: daysFromNow(-10) });
await scheduleReminder(db, user, await getDebt(db, user.id, tom.id), {
	message: "Hi Tom, a friendly reminder about the concert tickets. The details are here: {link}",
	on: daysFromNow(7),
	repeat: { every: "month" },
});

const sarah = await add(
	"Sarah: overdue, with a payment plan to answer",
	owedToMe("Sarah", "600", {
		lentOn: daysFromNow(-90),
		dueOn: daysFromNow(-5),
		note: "Deposit for the flat",
	}),
);
await proposePlan(db, await getDebt(db, user.id, sarah.id), {
	installment: "100",
	interval: "monthly",
	startOn: daysFromNow(14),
});

const emily = await add(
	"Emily: a reported payment to confirm, and a message",
	owedToMe("Emily", "40", { lentOn: daysFromNow(-6), note: "Dinner" }),
);
const emilyNow = await getDebt(db, user.id, emily.id);
await reportPayment(db, emilyNow, { amount: "25", note: "Bank transfer" });
await debtorMessage(db, emilyNow, "I'll send the rest on Friday.");

const james = await add(
	"James: disputed",
	owedToMe("James", "120", { lentOn: daysFromNow(-30), note: "Car repair" }),
);
await dispute(db, await getDebt(db, user.id, james.id), "We agreed to split this one.", "60");

const settled = await add(
	"Tom: paid in full",
	owedToMe("Tom", "15", { lentOn: daysFromNow(-20), note: "Taxi" }),
);
await recordPayment(db, user, settled.id, { amount: "15" });

await add("", {
	direction: "owed_by_me",
	counterpartyName: "Emma",
	amount: "80",
	dueOn: daysFromNow(10),
	note: "Groceries",
});

const [code] = await regenerateRecoveryCodes(db, user.id);

// Everything else the account has goes with it.
const replace = [`DELETE FROM users WHERE id = '${USER_ID}'`, ...writes].join(";\n");
const { status } = spawnSync(
	"pnpm",
	["exec", "cf", "d1", "raw", LOCAL_DB_ID, "--local", "--sql", replace],
	{ cwd: root, stdio: ["ignore", "ignore", "inherit"] },
);
if (status) process.exit(status);

console.log(`✓ Sample account "Alex Sample" is ready.

Sign in at http://localhost:5173/login under "Lost your passkey?", with this code (works once):
  ${code}

Debt pages:
${pages.join("\n")}`);
