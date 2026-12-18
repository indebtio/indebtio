import { Operations, operations, type ApiError, type OperationId } from "./generated.ts";

export * from "./generated.ts";
export { verifyWebhook, type WebhookMessage } from "./webhook.ts";

export interface IndebtioOptions {
	/** Make one on https://indebt.io/account. */
	apiKey: string;
	/** Only for your own copy of Indebtio. */
	baseUrl?: string;
	fetch?: typeof fetch;
}

/** An answer other than success. `code` is stable; `message` says what to do. */
export class IndebtioError extends Error {
	override name = "IndebtioError";
	readonly status: number;
	readonly code: string;
	readonly issues: { path: string; message: string }[];

	constructor(status: number, body?: Partial<ApiError["error"]>) {
		super(body?.message ?? `Indebtio answered with HTTP ${status}.`);
		this.status = status;
		this.code = body?.code ?? "internal";
		this.issues = body?.issues ?? [];
	}
}

export class Indebtio extends Operations {
	readonly #options: IndebtioOptions;

	constructor(options: IndebtioOptions) {
		super();
		this.#options = options;
	}

	/** Runs an operation by its id. The methods below are easier to use. */
	async request<T>(id: OperationId, input: object = {}): Promise<T> {
		const { method, path } = operations[id];
		const rest = { ...input } as Record<string, unknown>;
		const filled = path.replace(/\{(\w+)\}/g, (_, name: string) => {
			const value = rest[name];
			delete rest[name];
			if (typeof value !== "string" || !value) throw new TypeError(`${name} is missing`);
			return encodeURIComponent(value);
		});
		const base = this.#options.baseUrl ?? "https://indebt.io";
		const url = new URL(`/api/v1${filled}`, base);
		const headers: Record<string, string> = { Authorization: `Bearer ${this.#options.apiKey}` };
		let body: string | undefined;
		if (method === "POST" || method === "PATCH") {
			headers["Content-Type"] = "application/json";
			body = JSON.stringify(rest);
		} else {
			for (const [name, value] of Object.entries(rest)) {
				if (value !== undefined) url.searchParams.set(name, String(value));
			}
		}
		const send = this.#options.fetch ?? fetch;
		const response = await send(url, { method, headers, body });
		const answer: unknown = await response.json().catch(() => undefined);
		if (!response.ok) {
			throw new IndebtioError(response.status, (answer as ApiError | undefined)?.error);
		}
		return answer as T;
	}
}
