// Writes src/generated.ts from openapi.json. With --check, fails if it's out of date.
// openapi.json itself is a snapshot of what the app serves (apps/worker/test/openapi.test.ts).
import { readFileSync, writeFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const spec = JSON.parse(read("../openapi.json"));
const upper = (name) => name[0].toUpperCase() + name.slice(1);
const comment = (text, indent) =>
	text ? `${indent}/** ${text.replaceAll("*/", "* /")} */\n` : "";

function type(schema, indent = "") {
	if (schema.$ref) return upper(schema.$ref.split("/").pop());
	if (schema.const !== undefined) return JSON.stringify(schema.const);
	if (schema.enum) return schema.enum.map((v) => JSON.stringify(v)).join(" | ");
	const options = schema.anyOf ?? schema.oneOf;
	if (options) return options.map((s) => type(s, indent)).join(" | ");
	if (Array.isArray(schema.type)) {
		return schema.type.map((t) => type({ ...schema, type: t }, indent)).join(" | ");
	}
	if (schema.type === "array") return `Array<${type(schema.items, indent)}>`;
	if (schema.type === "object") {
		if (!schema.properties) return "Record<string, unknown>";
		return object(schema.properties, schema.required ?? [], indent);
	}
	const plain = { integer: "number", number: "number", string: "string", boolean: "boolean", null: "null" };
	if (schema.type && !plain[schema.type]) throw new Error(`Unknown type: ${JSON.stringify(schema)}`);
	return plain[schema.type] ?? "unknown";
}

function object(properties, required, indent = "") {
	const inner = `${indent}\t`;
	const lines = Object.entries(properties).map(
		([name, schema]) =>
			`${comment(schema.description, inner)}${inner}${name}${required.includes(name) ? "" : "?"}: ${type(schema, inner)};\n`,
	);
	return `{\n${lines.join("")}${indent}}`;
}

/** Every plain type a value may have, looking inside nested alternatives. */
function kinds(schema) {
	const options = schema.anyOf ?? schema.oneOf;
	if (options) return options.flatMap(kinds);
	if (schema.const !== undefined) return [typeof schema.const];
	if (schema.enum) return schema.enum.map((v) => typeof v);
	return [schema.type].flat();
}

/** How the command line reads a flag's text. Text wins over number, so amounts stay exact. */
function kind(schema) {
	const all = kinds(schema);
	if (all.includes("string")) return "string";
	if (all.includes("object") || all.includes("array")) return "json";
	if (all.includes("boolean")) return "boolean";
	if (all.includes("number") || all.includes("integer")) return "number";
	throw new Error(`Can't tell what this is: ${JSON.stringify(schema)}`);
}

let types = "";
for (const [name, schema] of Object.entries(spec.components.schemas)) {
	types += `export type ${upper(name)} = ${type(schema)};\n\n`;
}
let methods = "";
let operations = "";
for (const [path, byMethod] of Object.entries(spec.paths)) {
	for (const [method, op] of Object.entries(byMethod)) {
		const body = op.requestBody?.content["application/json"].schema;
		const properties = {
			...Object.fromEntries(op.parameters.map((p) => [p.name, p.schema])),
			...body?.properties,
		};
		const required = [
			...op.parameters.filter((p) => p.required).map((p) => p.name),
			...(body?.required ?? []),
		];
		const input = `${upper(op.operationId)}Input`;
		const hasInput = Object.keys(properties).length > 0;
		const answer = Object.entries(op.responses).find(([status]) => status.startsWith("2"))[1];
		const output = type(answer.content["application/json"].schema);
		if (hasInput) types += `export type ${input} = ${object(properties, required)};\n\n`;
		const argument = hasInput ? `input: ${input}${required.length ? "" : " = {}"}` : "";
		methods += `\n${comment(op.summary, "\t")}\t${op.operationId}(${argument}): Promise<${output}> {\n\t\treturn this.request("${op.operationId}"${hasInput ? ", input" : ""});\n\t}\n`;
		const fields = Object.entries(properties).map(([n, s]) => `${n}: "${kind(s)}"`);
		operations += `\t${op.operationId}: {\n\t\tmethod: "${method.toUpperCase()}",\n\t\tpath: "${path}",\n\t\tsummary: ${JSON.stringify(op.summary)},\n\t\trequired: ${JSON.stringify(required)},\n\t\tfields: { ${fields.join(", ")} },\n\t},\n`;
	}
}

const output = `// Made by scripts/generate.mjs from openapi.json. Don't edit it by hand.

${types}export interface Operation {
	method: string;
	path: string;
	summary: string;
	required: string[];
	fields: Record<string, "string" | "number" | "boolean" | "json">;
}

export const operations = {
${operations}} satisfies Record<string, Operation>;

export type OperationId = keyof typeof operations;

export abstract class Operations {
	protected abstract request<T>(id: OperationId, input?: object): Promise<T>;
${methods}}
`;

const target = new URL("../src/generated.ts", import.meta.url);
if (process.argv.includes("--check")) {
	if (read("../src/generated.ts") !== output) {
		console.error("packages/sdk/src/generated.ts is out of date. Run: pnpm --filter @indebtio/sdk generate");
		process.exit(1);
	}
} else writeFileSync(target, output);
