#!/usr/bin/env node
import { Indebtio, IndebtioError, operations, type OperationId } from "./index.ts";

declare const process: {
	argv: string[];
	env: Record<string, string | undefined>;
	exitCode?: number;
};

/** Command → operation, and which inputs are given in order instead of as flags. */
const COMMANDS: Record<string, [OperationId, ...string[]]> = {
	account: ["getAccount"],
	"account update": ["updateAccount"],
	briefing: ["getBriefing"],
	"debts list": ["listDebts"],
	"debts show": ["getDebt", "debtId"],
	"debts add": ["createDebt", "counterpartyName", "amount", "currency"],
	"debts update": ["updateDebt", "debtId"],
	"debts close": ["closeDebt", "debtId", "outcome"],
	"debts delete": ["deleteDebt", "debtId"],
	"debts access": ["regenerateAccess", "debtId"],
	"debts reply": ["reply", "debtId", "message"],
	"payments add": ["recordPayment", "debtId", "amount", "currency"],
	"payments respond": ["respondToPayment", "paymentId", "decision"],
	"payments undo": ["undoPayment", "paymentId", "reason"],
	"bills split": ["splitBill", "total", "people", "currency"],
	"people show": ["getPerson", "person"],
	"people pay": ["spreadPayment", "person", "amount", "currency"],
	"reminders list": ["listReminders"],
	"reminders add": ["scheduleReminder", "debtId", "on", "message"],
	"reminders update": ["updateReminder", "reminderId"],
	"reminders sent": ["markReminderSent", "nudgeId"],
	"webhooks list": ["listWebhooks"],
	"webhooks add": ["createWebhook", "url"],
	"webhooks delete": ["deleteWebhook", "webhookId"],
	export: ["exportData"],
};

class UsageError extends Error {}

function usage(command?: string): string {
	if (command) {
		const [id, ...ordered] = COMMANDS[command]!;
		const { summary, fields, required } = operations[id];
		const needed: readonly string[] = required;
		const args = ordered.map((n) => (needed.includes(n) ? ` <${n}>` : ` [${n}]`)).join("");
		const flags = Object.keys(fields).filter((name) => !ordered.includes(name));
		return `${summary}\n\n  indebtio ${command}${args}\n${flags.map((name) => `    --${name}${needed.includes(name) ? " (required)" : ""}`).join("\n")}`;
	}
	const width = Math.max(...Object.keys(COMMANDS).map((name) => name.length));
	const lines = Object.entries(COMMANDS).map(
		([name, [id]]) => `  ${name.padEnd(width)}  ${operations[id].summary}`,
	);
	return `Usage: indebtio <command> [--json]\n\n${lines.join("\n")}\n\nindebtio <command> --help shows its options.\nSet INDEBTIO_API_KEY to a key from https://indebt.io/account.`;
}

/** "Tom, Grace=10": Grace owes 10, and Tom an equal share of the rest. */
const readPeople = (text: string) =>
	text.split(",").map((part) => {
		const [name, amount] = part.split("=").map((word) => word.trim());
		return amount ? { name, amount } : { name };
	});

function read(name: string, text: string, kind: string | undefined): unknown {
	if (!kind) throw new UsageError(`There's no option --${name}.`);
	if (name === "people" && !text.trim().startsWith("[")) return readPeople(text);
	if (text === "null") return null;
	if (kind === "string") return text;
	if (kind === "boolean" && (text === "true" || text === "false")) return text === "true";
	if (kind === "number" && text.trim() && Number.isFinite(Number(text))) return Number(text);
	if (kind === "json") {
		try {
			return JSON.parse(text);
		} catch {
			// Reported below.
		}
	}
	throw new UsageError(`--${name} must be ${kind === "json" ? "JSON" : `a ${kind}`}.`);
}

function parse(args: string[]) {
	const words: string[] = [];
	while (args[0] && !args[0].startsWith("-") && words.length < 2) words.push(args.shift()!);
	let command = words.join(" ");
	if (!(command in COMMANDS) && words[0] && words[0] in COMMANDS) {
		args.unshift(...words.splice(1));
		command = words[0];
	}
	if (!(command in COMMANDS)) return { command: undefined, help: true, json: false, input: {} };
	const [id, ...ordered] = COMMANDS[command]!;
	const fields: Record<string, string> = operations[id].fields;
	const input: Record<string, unknown> = {};
	let json = false;
	while (args.length) {
		const arg = args.shift()!;
		if (arg === "--help" || arg === "-h") return { command, help: true, json, input };
		if (arg === "--json") json = true;
		else if (arg.startsWith("--")) {
			const [name, inline] = arg.slice(2).split(/=(.*)/s) as [string, string?];
			const isSwitch =
				fields[name] === "boolean" && !["true", "false"].includes(args[0] ?? "");
			const value = inline ?? (isSwitch ? "true" : args.shift());
			if (value === undefined) throw new UsageError(`--${name} needs a value.`);
			input[name] = read(name, value, fields[name]);
		} else {
			const name = ordered.shift();
			if (!name) throw new UsageError(`Didn't expect "${arg}".`);
			input[name] = read(name, arg, fields[name]);
		}
	}
	if (id === "createDebt") input.direction ??= "owed_to_me";
	return { command, help: false, json, input };
}

/** Names and notes can hold anything; control characters could rewrite the terminal. */
const clean = (text: string) => text.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ");

function table(rows: string[][]): string {
	const widths = rows[0]!.map((_, i) => Math.max(...rows.map((row) => row[i]!.length)));
	return rows
		.map((row) =>
			row
				.map((cell, i) => cell.padEnd(widths[i]!))
				.join("  ")
				.trimEnd(),
		)
		.join("\n");
}

async function main() {
	const { command, help, json, input } = parse(process.argv.slice(2));
	if (help || !command) {
		console.log(usage(command));
		if (!command && process.argv.length > 2 && !/^(-h|--help|help)$/.test(process.argv[2]!)) {
			process.exitCode = 2;
		}
		return;
	}
	const apiKey = process.env.INDEBTIO_API_KEY;
	if (!apiKey) {
		throw new UsageError("Set INDEBTIO_API_KEY to a key from https://indebt.io/account.");
	}
	const client = new Indebtio({ apiKey, baseUrl: process.env.INDEBTIO_URL });
	if (command === "debts list" && !json) {
		const { debts, total } = await client.listDebts(input);
		if (!debts.length) return console.log("No debts.");
		const rows = debts.map((d) => [
			clean(d.counterpartyName),
			d.direction === "owed_to_me" ? "owes you" : "you owe",
			d.balanceText,
			d.dueOn ? `${d.dueOn}${d.overdue ? " (overdue)" : ""}` : "-",
			d.status,
			d.id,
		]);
		console.log(table([["NAME", "", "LEFT", "DUE", "STATUS", "ID"], ...rows]));
		const next = Number(input.offset ?? 0) + debts.length;
		if (next < total) console.log(`${total - next} more: add --offset ${next}`);
		return;
	}
	console.log(JSON.stringify(await client.request(COMMANDS[command]![0], input), null, 2));
}

try {
	await main();
} catch (error) {
	process.exitCode = error instanceof UsageError ? 2 : 1;
	console.error(error instanceof Error ? error.message : error);
	if (error instanceof IndebtioError) {
		for (const issue of error.issues) console.error(`  ${issue.path}: ${issue.message}`);
	}
}
