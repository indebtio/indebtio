/** The parts of JSON Schema that openapi.json uses, for the API reference. */
import spec from "@indebtio/sdk/openapi.json";

export type Schema = {
	$ref?: string;
	type?: string | string[];
	const?: unknown;
	enum?: unknown[];
	anyOf?: Schema[];
	oneOf?: Schema[];
	items?: Schema;
	properties?: Record<string, Schema>;
	required?: string[];
	description?: string;
};

const schemas = spec.components.schemas as unknown as Record<string, Schema>;

/** The schema itself, if this only points to one. */
export const resolve = (schema: Schema): Schema =>
	schema.$ref ? (schemas[schema.$ref.split("/").pop()!] ?? {}) : schema;

const isNull = (schema: Schema) => schema.type === "null";
const options = (schema: Schema) => schema.anyOf ?? schema.oneOf;

/**
 * Whether an object is clearer written out in its type than as a list of its own: money
 * ({ amount, currency }), or up to three fields that need no explanation.
 */
function isSmall({ properties = {} }: Schema): boolean {
	const names = Object.keys(properties);
	if (names.join() === "amount,currency") return true;
	return names.length <= 3 && !Object.values(properties).some((s) => resolve(s).description);
}

/** `full` writes out every object, for alternatives: those have no list of their own. */
export function typeOf(given: Schema, full = false): string {
	const schema = resolve(given);
	if (schema.const !== undefined) return JSON.stringify(schema.const);
	if (schema.enum) return schema.enum.map((v) => JSON.stringify(v)).join(" | ");
	const any = options(schema);
	if (any) {
		const alternatives = any.filter((s) => !isNull(s)).length > 1;
		return any.map((s) => typeOf(s, full || alternatives)).join(" | ");
	}
	if (schema.type === "array") {
		const item = typeOf(schema.items ?? {}, full);
		return item.includes(" | ") ? `(${item})[]` : `${item}[]`;
	}
	if (schema.properties) {
		if (!full && !isSmall(schema)) return "object";
		const { properties, required = [] } = schema;
		return `{ ${Object.entries(properties)
			.map(([name, s]) => `${name}${required.includes(name) ? "" : "?"}: ${typeOf(s, full)}`)
			.join(", ")} }`;
	}
	return [schema.type ?? "any"].flat().join(" | ");
}

/** The fields of an object too large to write in its type: on its own, in a list, or "or null". */
export function nested(given: Schema): Schema | undefined {
	const schema = resolve(given);
	if (schema.type === "array") return nested(schema.items ?? {});
	const others = options(schema)?.filter((s) => !isNull(s));
	if (others) return others.length === 1 ? nested(others[0]!) : undefined;
	return schema.properties && !isSmall(schema) ? schema : undefined;
}
