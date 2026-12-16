import { exports } from "cloudflare:workers";

export const BASE = "http://localhost:5173";

/** A minimal browser: keeps cookies and sends Origin on non-GET requests. */
export class Browser {
	cookies = new Map<string, string>();
	// Each browser gets its own IP, so the sign-in rate limit applies per test browser.
	ip = `10.0.${Math.floor(Math.random() * 256)}.${Math.floor(Math.random() * 256)}`;

	async fetch(path: string, init: RequestInit = {}): Promise<Response> {
		const headers = new Headers(init.headers);
		if (this.cookies.size)
			headers.set("Cookie", [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; "));
		if (init.method && init.method !== "GET") headers.set("Origin", BASE);
		if (!headers.has("Sec-Fetch-Site")) headers.set("Sec-Fetch-Site", "same-origin");
		headers.set("CF-Connecting-IP", this.ip);
		const response = await exports.default.fetch(
			new Request(new URL(path, BASE), { ...init, headers, redirect: "manual" }),
		);
		for (const cookie of response.headers.getSetCookie()) {
			const [pair = "", ...attributes] = cookie.split(";");
			const [name = "", value] = pair.split("=");
			const expired = attributes.some((a) => /max-age=0/i.test(a.trim()));
			if (expired || !value) this.cookies.delete(name.trim());
			else this.cookies.set(name.trim(), value);
		}
		return response;
	}

	async json<T>(path: string, body: unknown): Promise<{ status: number; data: T }> {
		const response = await this.fetch(path, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(body),
		});
		return { status: response.status, data: (await response.json()) as T };
	}
}
