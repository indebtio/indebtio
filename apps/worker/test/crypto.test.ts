import { describe, expect, it } from "vite-plus/test";
import { safeNext } from "../src/auth/session.ts";
import { base64url, fromBase64url, signToken, verifyToken } from "../src/crypto.ts";
import { normaliseRecoveryCode } from "../src/db/users.ts";

describe("signed tokens", () => {
	const secret = "a-secret-that-is-long-enough-for-tests";

	it("round-trips data for the same purpose", async () => {
		const token = await signToken(secret, "session", { uid: "u1" }, 60);
		expect(await verifyToken(secret, "session", token)).toEqual({ uid: "u1" });
	});

	it("rejects another purpose, another secret, tampering and expiry", async () => {
		const token = await signToken(secret, "session", { uid: "u1" }, 60);
		expect(await verifyToken(secret, "flow:login", token)).toBeNull();
		expect(await verifyToken("another-secret-entirely-xxxxxxxxxx", "session", token)).toBeNull();
		const [payload, signature] = token.split(".");
		const forged = base64url(
			new TextEncoder().encode(JSON.stringify({ p: "session", d: { uid: "admin" }, e: 9e9 })),
		);
		expect(await verifyToken(secret, "session", `${forged}.${signature}`)).toBeNull();
		expect(await verifyToken(secret, "session", `${payload}`)).toBeNull();
		const expired = await signToken(secret, "session", { uid: "u1" }, -1);
		expect(await verifyToken(secret, "session", expired)).toBeNull();
	});

	it("base64url round-trips bytes", () => {
		const bytes = crypto.getRandomValues(new Uint8Array(33));
		expect(fromBase64url(base64url(bytes))).toEqual(bytes);
	});
});

describe("safeNext", () => {
	it("keeps same-site paths and rejects everything else", () => {
		expect(safeNext("/authorize?client_id=x")).toBe("/authorize?client_id=x");
		expect(safeNext("https://evil.example")).toBe("/account");
		expect(safeNext("//evil.example")).toBe("/account");
		expect(safeNext("/\\evil.example")).toBe("/account");
		expect(safeNext(undefined)).toBe("/account");
	});
});

it("normalises recovery codes typed in any format", () => {
	expect(normaliseRecoveryCode("abcd-efgh-jk23")).toBe("ABCDEFGHJK23");
	expect(normaliseRecoveryCode(" ABCD EFGH JK23 ")).toBe("ABCDEFGHJK23");
});
