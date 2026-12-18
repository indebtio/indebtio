import { base64url, fromBase64url, randomId } from "../crypto.ts";

/** Google sign-in is optional: it is offered only when both client values are set. */
export function googleEnabled(env: Env): boolean {
	return Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET);
}

function redirectUri(env: Env): string {
	return new URL("/auth/google/callback", env.PUBLIC_URL).toString();
}

export async function googleAuthorizeUrl(
	env: Env,
): Promise<{ url: string; state: string; verifier: string }> {
	const state = randomId();
	const verifier = randomId(32);
	const challenge = base64url(
		new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))),
	);
	const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
	url.search = new URLSearchParams({
		client_id: env.GOOGLE_CLIENT_ID,
		redirect_uri: redirectUri(env),
		response_type: "code",
		scope: "openid profile",
		state,
		code_challenge: challenge,
		code_challenge_method: "S256",
		prompt: "select_account",
	}).toString();
	return { url: url.toString(), state, verifier };
}

/**
 * Exchanges the code for tokens and returns the Google account's subject and name.
 * The ID token comes straight from Google's token endpoint over TLS, so per
 * OpenID Connect Core 3.1.3.7 its signature need not be checked; issuer,
 * audience and expiry still are.
 */
export async function googleIdentity(
	env: Env,
	code: string,
	verifier: string,
): Promise<{ sub: string; name: string }> {
	const response = await fetch("https://oauth2.googleapis.com/token", {
		method: "POST",
		headers: { "Content-Type": "application/x-www-form-urlencoded" },
		body: new URLSearchParams({
			code,
			client_id: env.GOOGLE_CLIENT_ID,
			client_secret: env.GOOGLE_CLIENT_SECRET,
			redirect_uri: redirectUri(env),
			grant_type: "authorization_code",
			code_verifier: verifier,
		}),
	});
	if (!response.ok) throw new Error(`Google token exchange failed: ${response.status}`);
	const { id_token: idToken } = (await response.json()) as { id_token?: string };
	const payload = idToken?.split(".")[1];
	if (!payload) throw new Error("Google returned no ID token");
	const claims = JSON.parse(new TextDecoder().decode(fromBase64url(payload))) as {
		iss: string;
		aud: string;
		exp: number;
		sub: string;
		name?: string;
		given_name?: string;
	};
	const issuerOk =
		claims.iss === "https://accounts.google.com" || claims.iss === "accounts.google.com";
	if (!issuerOk || claims.aud !== env.GOOGLE_CLIENT_ID || claims.exp < Date.now() / 1000) {
		throw new Error("Google ID token failed validation");
	}
	return { sub: claims.sub, name: (claims.given_name ?? claims.name ?? "").slice(0, 60) };
}
