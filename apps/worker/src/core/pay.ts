/**
 * How the other person can pay, shown on the debt page once they've entered the
 * code. Indebtio only shows what the user wrote and never touches the money.
 *
 * It's set only on the account page, after a fresh sign-in, and not by an MCP
 * tool: the other person's messages reach the assistant, and no text should ever
 * be able to change where the money goes.
 */
import { encode } from "uqr";
import type { User } from "../db/users.ts";
import { DomainError } from "./errors.ts";
import { toDecimal } from "./money.ts";

export interface PayDetails {
	/** The account holder. Banks compare it with the IBAN. */
	name: string | null;
	iban: string | null;
	link: string | null;
	note: string | null;
}

/**
 * Where a payment link may lead: services where people pay each other. Any other
 * address could be a page that only looks like one.
 */
export const PAY_SITES = [
	"paypal.me",
	"paypal.com",
	"revolut.me",
	"wise.com",
	"mobilepay.dk",
	"mobilepay.fi",
	"vipps.no",
	"venmo.com",
	"cash.app",
	"monzo.me",
	"bunq.me",
	"tikkie.me",
	"twint.ch",
	"satispay.com",
	"lydia.me",
];

function payLink(value: string): string {
	let url: URL;
	try {
		url = new URL(/^[a-z]+:/i.test(value) ? value : `https://${value}`);
	} catch {
		throw new DomainError("That payment link isn't a web address.");
	}
	const known = PAY_SITES.some(
		(site) => url.hostname === site || url.hostname.endsWith(`.${site}`),
	);
	if (url.protocol !== "https:" || url.port || url.username || url.password || !known) {
		throw new DomainError(
			`Payment links can be from ${PAY_SITES.join(", ")}. For another service, write how to pay in the last field.`,
		);
	}
	return url.toString();
}

/** Checks an IBAN's length and check digits, which catch a mistyped one. */
export function parseIban(value: string): string {
	const iban = value.replace(/[\s-]/g, "").toUpperCase();
	const wrong = () =>
		new DomainError("That IBAN isn't right: a letter or digit may be missing or wrong.");
	if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(iban)) throw wrong();
	let rest = 0;
	for (const char of iban.slice(4) + iban.slice(0, 4)) {
		// A is 10, B is 11 and so on: exactly what base 36 gives.
		for (const digit of String(parseInt(char, 36))) rest = (rest * 10 + Number(digit)) % 97;
	}
	if (rest !== 1) throw wrong();
	return iban;
}

export function parsePayDetails(input: Record<keyof PayDetails, string>): PayDetails {
	const line = (value: string) => value.replace(/\s+/g, " ").trim();
	const name = line(input.name).slice(0, 70) || null;
	const iban = input.iban.trim() ? parseIban(input.iban) : null;
	const link = input.link.trim() ? payLink(input.link.trim()) : null;
	const note = line(input.note).slice(0, 200) || null;
	if (iban && !name) throw new DomainError("Write the name on the bank account too.");
	return { name: iban ? name : null, iban, link, note };
}

export function payDetails(user: User): PayDetails | null {
	const { pay_name: name, pay_iban: iban, pay_link: link, pay_note: note } = user;
	return iban || link || note ? { name, iban, link, note } : null;
}

export async function savePayDetails(
	db: D1Database,
	userId: string,
	{ name, iban, link, note }: PayDetails,
): Promise<void> {
	await db
		.prepare("UPDATE users SET pay_name = ?, pay_iban = ?, pay_link = ?, pay_note = ? WHERE id = ?")
		.bind(name, iban, link, note, userId)
		.run();
}

/** The most a SEPA QR code can ask for. */
const MAX_CENTS = 99_999_999_999;

/**
 * The SEPA credit transfer QR code (EPC069-12) that European banking apps scan
 * to fill in a transfer. Euro only.
 */
export function sepaQr(
	pay: PayDetails,
	minor: number,
	currency: string,
	reference: string,
): string | null {
	if (!pay.iban || !pay.name || currency !== "EUR" || minor > MAX_CENTS) return null;
	return [
		"BCD",
		"002",
		"1", // UTF-8
		"SCT",
		"", // BIC: not needed since version 002
		pay.name,
		pay.iban,
		`EUR${toDecimal(minor, "EUR")}`,
		"",
		"",
		reference.replace(/\s+/g, " ").trim().slice(0, 140),
	].join("\n");
}

/** A QR code as one SVG path, a square per dark module, and its width in modules. */
export function qrPath(text: string): { path: string; size: number } {
	// Any mask can be read. Trying all eight for the neatest takes most of the free plan's 10 ms.
	const { data, size } = encode(text, { ecc: "M", border: 4, maskPattern: 2 });
	let path = "";
	data.forEach((row, y) => {
		for (let x = 0; x < size; x++) {
			if (!row[x]) continue;
			const start = x;
			while (row[x + 1]) x++;
			path += `M${start} ${y}h${x - start + 1}v1H${start}z`;
		}
	});
	return { path, size };
}
