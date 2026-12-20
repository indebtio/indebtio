/** The OpenAPI document, made from the same schemas the routes check input with. */
import { z } from "zod";
import { callerSchema, pathParams, ROUTES } from "./routes.ts";
import { error, results, webhookInput } from "./schemas.ts";

type Json = Record<string, unknown>;

function jsonSchema(schema: z.ZodType, io: "input" | "output"): Json {
	const { $schema: _, ...rest } = z.toJSONSchema(schema, { io }) as Json;
	return rest;
}

const body = (schema: Json) => ({ "application/json": { schema } });
const failure = (description: string) => ({
	description,
	content: body({ $ref: "#/components/schemas/ApiError" }),
});

function build(publicUrl: string): Json {
	const paths: Record<string, Json> = {};
	for (const route of ROUTES) {
		const path = route.path.replaceAll(/:(\w+)/g, "{$1}");
		const input = jsonSchema(callerSchema(route), "input");
		const fields = Object.entries((input.properties ?? {}) as Record<string, Json>);
		const required = (input.required ?? []) as string[];
		const hasBody = route.method === "post" || route.method === "patch";
		(paths[path] ??= {})[route.method] = {
			operationId: route.id,
			summary: route.summary,
			parameters: [
				...pathParams(route.path).map((name) => ({
					name,
					in: "path",
					required: true,
					schema: { type: "string" },
				})),
				...(hasBody
					? []
					: fields.map(([name, schema]) => ({
							name,
							in: "query",
							required: required.includes(name),
							schema,
						}))),
			],
			...(hasBody && fields.length
				? { requestBody: { required: required.length > 0, content: body(input) } }
				: {}),
			responses: {
				[route.status ?? 200]: {
					description: "Done",
					content: body({ $ref: `#/components/schemas/${route.result}` }),
				},
				400: failure("The input isn't valid"),
				401: failure("The API key is missing or wrong"),
				...(route.method === "get" ? {} : { 403: failure("The API key can only read") }),
				...(route.path.includes(":") ? { 404: failure("It doesn't exist, or isn't yours") } : {}),
				422: failure("The rules don't allow it; the message says why"),
				429: failure("Too many requests; wait a minute"),
			},
		};
	}
	const ok = (status: number, name: string, extra: Json = {}) => ({
		[status]: { description: "Done", content: body({ $ref: `#/components/schemas/${name}` }) },
		401: failure("The API key is missing or wrong"),
		429: failure("Too many requests; wait a minute"),
		...extra,
	});
	const readOnly = { 403: failure("The API key can only read") };
	paths["/webhooks"] = {
		get: {
			operationId: "listWebhooks",
			summary: "Your webhooks, and how their last delivery went",
			parameters: [],
			responses: ok(200, "webhooks"),
		},
		post: {
			operationId: "createWebhook",
			summary: "Get a signed POST when something happens. The secret is only in this answer",
			parameters: [],
			requestBody: { required: true, content: body(jsonSchema(webhookInput, "input")) },
			responses: ok(201, "webhookCreated", {
				...readOnly,
				400: failure("The input isn't valid"),
				422: failure("The rules don't allow it; the message says why"),
			}),
		},
	};
	paths["/webhooks/{webhookId}"] = {
		delete: {
			operationId: "deleteWebhook",
			summary: "Delete a webhook",
			parameters: [{ name: "webhookId", in: "path", required: true, schema: { type: "string" } }],
			responses: ok(200, "webhookDeleted", {
				...readOnly,
				404: failure("It doesn't exist, or isn't yours"),
			}),
		},
	};
	paths["/export"] = {
		get: {
			operationId: "exportData",
			summary: "Everything stored about your debts",
			parameters: [],
			responses: {
				200: { description: "Done", content: body({ type: "object" }) },
				401: failure("The API key is missing or wrong"),
				429: failure("Too many requests; wait a minute"),
			},
		},
	};
	return {
		openapi: "3.1.0",
		info: {
			title: "Indebtio API",
			version: "1",
			description: `Keep track of money people owe you, and money you owe. Make an API key on ${new URL(publicUrl).host}/account. Each key can make 60 requests a minute. Amounts are decimal strings.`,
			license: { name: "AGPL-3.0", identifier: "AGPL-3.0-only" },
		},
		servers: [{ url: new URL("/api/v1", publicUrl).toString() }],
		security: [{ apiKey: [] }],
		paths,
		components: {
			securitySchemes: { apiKey: { type: "http", scheme: "bearer" } },
			schemas: {
				...Object.fromEntries(
					Object.entries(results).map(([name, schema]) => [name, jsonSchema(schema, "output")]),
				),
				ApiError: jsonSchema(error, "output"),
			},
		},
	};
}

let cached: Json | undefined;
export const openApi = (publicUrl: string): Json => (cached ??= build(publicUrl));
