import { base64url } from "../src/crypto.ts";

// A software WebAuthn authenticator for tests: ES256 keys, "none"
// attestation, and just enough CBOR to build what a real one returns.

const encoder = new TextEncoder();

function concat(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
	const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
	let offset = 0;
	for (const part of parts) {
		out.set(part, offset);
		offset += part.length;
	}
	return out;
}

type Cbor = number | string | Uint8Array | Map<Cbor, Cbor>;

function head(major: number, n: number): Uint8Array {
	if (n < 24) return Uint8Array.of((major << 5) | n);
	if (n < 256) return Uint8Array.of((major << 5) | 24, n);
	return Uint8Array.of((major << 5) | 25, n >> 8, n & 0xff);
}

function cbor(value: Cbor): Uint8Array {
	if (typeof value === "number") return value >= 0 ? head(0, value) : head(1, -1 - value);
	if (typeof value === "string") {
		const bytes = encoder.encode(value);
		return concat(head(3, bytes.length), bytes);
	}
	if (value instanceof Uint8Array) return concat(head(2, value.length), value);
	return concat(head(5, value.size), ...[...value].flatMap(([k, v]) => [cbor(k), cbor(v)]));
}

/** WebCrypto signs ECDSA as raw r||s; WebAuthn wants ASN.1 DER. */
function derSignature(raw: Uint8Array): Uint8Array {
	const integer = (bytes: Uint8Array) => {
		let i = 0;
		while (i < bytes.length - 1 && bytes[i] === 0) i++;
		const trimmed = bytes.slice(i);
		const body = trimmed[0]! & 0x80 ? concat(Uint8Array.of(0), trimmed) : trimmed;
		return concat(Uint8Array.of(0x02, body.length), body);
	};
	const sequence = concat(integer(raw.slice(0, 32)), integer(raw.slice(32)));
	return concat(Uint8Array.of(0x30, sequence.length), sequence);
}

async function sha256(data: Uint8Array | string): Promise<Uint8Array> {
	const bytes = typeof data === "string" ? encoder.encode(data) : data;
	return new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>));
}

function counterBytes(n: number): Uint8Array {
	return Uint8Array.of((n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff);
}

export class SoftwareAuthenticator {
	private keys!: CryptoKeyPair;
	private userHandle = "";
	private counter = 0;
	readonly credentialId = crypto.getRandomValues(new Uint8Array(16));

	constructor(
		private readonly origin: string,
		private readonly rpId = new URL(origin).hostname,
	) {}

	/** Answers navigator.credentials.create() for the given creation options JSON. */
	async create(options: { challenge: string; user: { id: string } }) {
		this.keys = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
			"sign",
			"verify",
		])) as CryptoKeyPair;
		this.userHandle = options.user.id;
		const raw = new Uint8Array(
			(await crypto.subtle.exportKey("raw", this.keys.publicKey)) as ArrayBuffer,
		);
		const coseKey = cbor(
			new Map<Cbor, Cbor>([
				[1, 2], // kty: EC2
				[3, -7], // alg: ES256
				[-1, 1], // crv: P-256
				[-2, raw.slice(1, 33)],
				[-3, raw.slice(33, 65)],
			]),
		);
		const authData = concat(
			await sha256(this.rpId),
			Uint8Array.of(0x45), // user present, user verified, attested credential data
			counterBytes(this.counter),
			new Uint8Array(16), // AAGUID
			Uint8Array.of(0, this.credentialId.length),
			this.credentialId,
			coseKey,
		);
		const clientDataJSON = encoder.encode(
			JSON.stringify({
				type: "webauthn.create",
				challenge: options.challenge,
				origin: this.origin,
				crossOrigin: false,
			}),
		);
		const attestationObject = cbor(
			new Map<Cbor, Cbor>([
				["fmt", "none"],
				["attStmt", new Map()],
				["authData", authData],
			]),
		);
		const id = base64url(this.credentialId);
		return {
			id,
			rawId: id,
			type: "public-key",
			authenticatorAttachment: "platform",
			clientExtensionResults: {},
			response: {
				clientDataJSON: base64url(clientDataJSON),
				attestationObject: base64url(attestationObject),
				transports: ["internal"],
			},
		};
	}

	/** Answers navigator.credentials.get() for the given request options JSON. */
	async get(options: { challenge: string }, tamper = false) {
		this.counter += 1;
		const authenticatorData = concat(
			await sha256(this.rpId),
			Uint8Array.of(0x05),
			counterBytes(this.counter),
		);
		const clientDataJSON = encoder.encode(
			JSON.stringify({
				type: "webauthn.get",
				challenge: options.challenge,
				origin: this.origin,
				crossOrigin: false,
			}),
		);
		const signed = concat(authenticatorData, await sha256(clientDataJSON));
		if (tamper) signed[0] = signed[0]! ^ 0xff;
		const signature = new Uint8Array(
			await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, this.keys.privateKey, signed),
		);
		const id = base64url(this.credentialId);
		return {
			id,
			rawId: id,
			type: "public-key",
			authenticatorAttachment: "platform",
			clientExtensionResults: {},
			response: {
				clientDataJSON: base64url(clientDataJSON),
				authenticatorData: base64url(authenticatorData),
				signature: base64url(derSignature(signature)),
				userHandle: this.userHandle,
			},
		};
	}
}
