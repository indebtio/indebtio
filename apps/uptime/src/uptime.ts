/**
 * The uptime check. GitHub's check (.github/workflows/uptime.yml) also looks
 * from outside Cloudflare, but GitHub often skips scheduled runs, sometimes for
 * hours. Keep this in step with scripts/uptime.sh.
 */
const APP = "https://indebt.io";
const SITE = "https://indebtio.com";

export const CHECKS = [
	{ what: "The app answers", url: `${APP}/health`, expect: 200 },
	// Looks the link up in the database; an error there would be a 500. A link shorter
	// than 16 characters is turned away without looking.
	{ what: "The database answers", url: `${APP}/d/uptime-check-no-such-debt`, expect: 404 },
	// Without a token, the MCP server asks for one.
	{ what: "Assistants can connect", url: `${APP}/mcp`, expect: 401 },
	{
		what: "Sign-in discovery works",
		url: `${APP}/.well-known/oauth-authorization-server`,
		expect: 200,
	},
	{ what: "The landing page is up", url: `${SITE}/`, expect: 200 },
];

/** What's wrong, one line per failed check. Empty when all is well. */
export async function findProblems({
	get = fetch as (url: string, init: RequestInit) => Promise<Response>,
	retryAfterMs = 20_000,
} = {}): Promise<string[]> {
	const status = async (url: string): Promise<string> => {
		try {
			const response = await get(url, {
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
		CHECKS.map(async ({ what, url, expect }) => {
			let got = await status(url);
			if (got !== String(expect)) {
				// Once more after a moment, so a network hiccup isn't an alarm.
				await new Promise((resolve) => setTimeout(resolve, retryAfterMs));
				got = await status(url);
			}
			return got === String(expect) ? [] : [`${what}: expected ${expect}, got ${got} (${url})`];
		}),
	);
	return results.flat();
}
