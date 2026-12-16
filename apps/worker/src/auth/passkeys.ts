import {
	generateAuthenticationOptions,
	generateRegistrationOptions,
	verifyAuthenticationResponse,
	verifyRegistrationResponse,
	type AuthenticationResponseJSON,
	type PublicKeyCredentialCreationOptionsJSON,
	type PublicKeyCredentialRequestOptionsJSON,
	type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { fromBase64url } from "../crypto.ts";
import type { PasskeyCredential } from "../db/users.ts";

export function relyingParty(env: Env): { rpID: string; origin: string } {
	const url = new URL(env.PUBLIC_URL);
	return { rpID: url.hostname, origin: url.origin };
}

export async function registrationOptions(
	env: Env,
	user: { webauthnId: string; name: string },
	excludeCredentialIds: string[] = [],
): Promise<PublicKeyCredentialCreationOptionsJSON> {
	return generateRegistrationOptions({
		rpName: "Indebtio",
		rpID: relyingParty(env).rpID,
		userName: user.name,
		userDisplayName: user.name,
		userID: fromBase64url(user.webauthnId),
		attestationType: "none",
		excludeCredentials: excludeCredentialIds.map((id) => ({ id })),
		authenticatorSelection: { residentKey: "required", userVerification: "preferred" },
	});
}

export async function verifyRegistration(
	env: Env,
	response: RegistrationResponseJSON,
	expectedChallenge: string,
) {
	const { rpID, origin } = relyingParty(env);
	let result;
	try {
		result = await verifyRegistrationResponse({
			response,
			expectedChallenge,
			expectedOrigin: origin,
			expectedRPID: rpID,
			requireUserVerification: false,
		});
	} catch {
		// A wrong origin, challenge or malformed response is a refusal, not a server error.
		return null;
	}
	if (!result.verified) return null;
	return {
		credential: result.registrationInfo.credential,
		label: result.registrationInfo.passkeyProviderMetadata?.friendlyNames?.["en-US"] ?? null,
	};
}

export async function authenticationOptions(
	env: Env,
): Promise<PublicKeyCredentialRequestOptionsJSON> {
	// Discoverable credentials: the browser offers the passkeys it has for this site.
	return generateAuthenticationOptions({
		rpID: relyingParty(env).rpID,
		userVerification: "preferred",
	});
}

export async function verifyAuthentication(
	env: Env,
	response: AuthenticationResponseJSON,
	expectedChallenge: string,
	stored: PasskeyCredential,
): Promise<number | null> {
	const { rpID, origin } = relyingParty(env);
	let result;
	try {
		result = await verifyAuthenticationResponse({
			response,
			expectedChallenge,
			expectedOrigin: origin,
			expectedRPID: rpID,
			requireUserVerification: false,
			credential: {
				id: stored.external_id,
				publicKey: new Uint8Array(stored.public_key),
				counter: stored.counter,
				transports: stored.transports ? JSON.parse(stored.transports) : undefined,
			},
		});
	} catch {
		return null;
	}
	return result.verified ? result.authenticationInfo.newCounter : null;
}
