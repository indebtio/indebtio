/**
 * The uptime check. It runs in this Worker because it's deployed separately
 * from the app: a broken app can't report itself. GitHub's check
 * (.github/workflows/uptime.yml) also looks from outside Cloudflare, but GitHub
 * often skips scheduled runs, sometimes for hours.
 */
export const CHECKS = [
	{ what: "The app answers", path: "/health", expect: 200 },
	// Looks the link up in the database; an error there would be a 500.
	{ what: "The database answers", path: "/d/uptime-check", expect: 404 },
	// Without a token, the MCP server asks for one.
	{ what: "Assistants can connect", path: "/mcp", expect: 401 },
	{
		what: "Sign-in discovery works",
		path: "/.well-known/oauth-authorization-server",
		expect: 200,
	},
];

/** What's wrong, one line per failed check. Empty when all is well. */
export async function findProblems(
	app: string,
	{ get = fetch as (url: string, init: RequestInit) => Promise<Response>, retryAfterMs = 20_000 } = {},
): Promise<string[]> {
	const status = async (path: string): Promise<string> => {
		try {
			const response = await get(app + path, {
				redirect: "manual",
				signal: AbortSignal.timeout(20_000),
			});
			await response.body?.cancel();
			return String(response.status);
		} catch {
			return "no answer";
		}
	};
	const results = await Promise.all(
		CHECKS.map(async ({ what, path, expect }) => {
			let got = await status(path);
			if (got !== String(expect)) {
				// Once more after a moment, so a network hiccup isn't an alarm.
				await new Promise((resolve) => setTimeout(resolve, retryAfterMs));
				got = await status(path);
			}
			return got === String(expect) ? [] : [`${what}: expected ${expect}, got ${got} (${app}${path})`];
		}),
	);
	return results.flat();
}
