/**
 * Who is using /admin. Cloudflare Access signs people in before a request
 * reaches the Worker and adds a signed token; checking it here means a missing
 * or misconfigured Access application closes the page instead of opening it.
 */
import { fromBase64url } from "../crypto.ts";

interface AccessConfig {
	/** e.g. "example.cloudflareaccess.com". */
	ACCESS_TEAM_DOMAIN: string;
	/** The Access application's audience tag. */
	ACCESS_AUD: string;
	/** "yes" only under `cf dev`, where there is no Access. */
	ADMIN_OPEN: string;
}

interface Claims {
	iss?: string;
	aud?: string | string[];
	exp?: number;
	nbf?: number;
	email?: string;
}

type Jwk = JsonWebKey & { kid?: string };

// Access rotates its keys every few weeks. An unknown key ID fetches them
// again, at most once a minute, so made-up tokens can't cause a fetch each.
const KEYS_TTL = 60 * 60 * 1000;
const REFETCH_AFTER = 60 * 1000;
let cached: { domain: string; keys: Jwk[]; at: number } | undefined;

async function signingKey(domain: string, kid: string): Promise<Jwk | undefined> {
	const age = cached?.domain === domain ? Date.now() - cached.at : Infinity;
	const known = age < KEYS_TTL ? cached!.keys.find((k) => k.kid === kid) : undefined;
	if (known || age < REFETCH_AFTER) return known;
	const response = await fetch(`https://${domain}/cdn-cgi/access/certs`);
	if (!response.ok) throw new Error(`Access keys: HTTP ${response.status}`);
	const { keys } = await response.json<{ keys: Jwk[] }>();
	cached = { domain, keys, at: Date.now() };
	return keys.find((k) => k.kid === kid);
}

function decode<T>(part: string): T {
	return JSON.parse(new TextDecoder().decode(fromBase64url(part))) as T;
}

/** The signed-in operator's email, or null if the request didn't come through Access. */
export async function operatorEmail(request: Request, env: AccessConfig): Promise<string | null> {
	if (env.ADMIN_OPEN === "yes") return "local development";
	const { ACCESS_TEAM_DOMAIN: domain, ACCESS_AUD: audience } = env;
	const token = request.headers.get("Cf-Access-Jwt-Assertion");
	if (!domain || !audience || !token) return null;
	const [header, payload, signature, extra] = token.split(".");
	if (!header || !payload || !signature || extra !== undefined) return null;
	try {
		const { alg, kid } = decode<{ alg?: string; kid?: string }>(header);
		if (alg !== "RS256" || !kid) return null;
		const jwk = await signingKey(domain, kid);
		if (!jwk) return null;
		const algorithm = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
		const key = await crypto.subtle.importKey("jwk", jwk, algorithm, false, ["verify"]);
		const signed = new TextEncoder().encode(`${header}.${payload}`);
		if (!(await crypto.subtle.verify(algorithm, key, fromBase64url(signature), signed)))
			return null;
		const claims = decode<Claims>(payload);
		const now = Date.now() / 1000;
		if (claims.iss !== `https://${domain}`) return null;
		if (![claims.aud].flat().includes(audience)) return null;
		if (!claims.exp || claims.exp <= now || (claims.nbf ?? 0) > now + 60) return null;
		return claims.email || null;
	} catch (error) {
		console.error("admin: couldn't check the Access token", error);
		return null;
	}
}
