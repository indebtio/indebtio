/**
 * Money is an integer in the currency's minor unit (øre, cents, yen) plus an
 * ISO 4217 code. Tools and pages exchange it as a decimal string ("2000.50").
 */
import { DomainError } from "./errors.ts";

const currencyCodes = new Set(Intl.supportedValuesOf("currency"));

/** The largest amount accepted, in major units: well past any loan between friends. */
const MAX_MAJOR = 1_000_000_000;

export function isCurrency(code: string): boolean {
	return currencyCodes.has(code);
}

/** Decimal places of a currency's minor unit: 2 for EUR and USD, 0 for JPY, 3 for KWD. */
export function minorDigits(currency: string): number {
	return (
		new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions()
			.maximumFractionDigits ?? 2
	);
}

/**
 * An amount with at most a decimal point left in it. People write both 2,000.50
 * and 2.000,50, and phones offer whichever separator their region uses, so a
 * lone comma is a decimal comma ("12,50") unless it could also be a thousands
 * separator ("2,000"). Then it's refused: guessing wrong is off by a thousand.
 */
function plainDecimal(amount: string, currency: string, digits: number): string {
	const clean = amount.replace(/\s/g, "");
	// Thousands in groups of three, then maybe the other separator and decimals.
	if (/^\d{1,3}(,\d{3})+\.\d+$/.test(clean) || /^\d{1,3}(,\d{3}){2,}$/.test(clean)) {
		return clean.replaceAll(",", "");
	}
	if (/^\d{1,3}(\.\d{3})+,\d+$/.test(clean) || /^\d{1,3}(\.\d{3}){2,}$/.test(clean)) {
		return clean.replaceAll(".", "").replace(",", ".");
	}
	const comma = /^(\d+),(\d+)$/.exec(clean);
	if (!comma) return clean;
	const [, whole = "", rest = ""] = comma;
	if (rest.length !== 3 || whole.length > 3) return `${whole}.${rest}`;
	if (digits === 0) return whole + rest;
	throw new DomainError(
		`"${amount.trim()}" can be read in two ways. Write ${whole}${rest} ${currency} without the comma, or use a point for decimals, like 12.50.`,
	);
}

/** Parses "2000", "2000.5", "2,000.50" or "2000,50" into minor units. Throws a DomainError if invalid. */
export function toMinor(amount: string, currency: string): number {
	const digits = minorDigits(currency);
	const match = /^(\d+)(?:\.(\d+))?$/.exec(plainDecimal(amount, currency, digits));
	if (!match)
		throw new DomainError(`"${amount}" isn't an amount. Use digits like 2000 or 2000.50.`);
	const [, whole = "0", fraction = ""] = match;
	if (fraction.length > digits) {
		throw new DomainError(
			digits === 0 ? `${currency} has no decimals.` : `${currency} has ${digits} decimals at most.`,
		);
	}
	if (Number(whole) > MAX_MAJOR) throw new DomainError("That amount is too large.");
	const minor = Number(whole) * 10 ** digits + Number(fraction.padEnd(digits, "0") || "0");
	if (minor <= 0) throw new DomainError("The amount must be more than zero.");
	return minor;
}

/** Minor units back to a plain decimal string: 200050 EUR → "2000.50". */
export function toDecimal(minor: number, currency: string): string {
	const digits = minorDigits(currency);
	const sign = minor < 0 ? "-" : "";
	const abs = Math.abs(minor);
	if (digits === 0) return `${sign}${abs}`;
	const whole = Math.floor(abs / 10 ** digits);
	const fraction = String(abs % 10 ** digits).padStart(digits, "0");
	return `${sign}${whole}.${fraction}`;
}

/** For people, e.g. "EUR 2,000.00". */
export function formatMoney(minor: number, currency: string): string {
	const digits = minorDigits(currency);
	return new Intl.NumberFormat("en", {
		style: "currency",
		currency,
		currencyDisplay: "code",
		minimumFractionDigits: digits,
		maximumFractionDigits: digits,
	})
		.format(minor / 10 ** digits)
		.replace(/\u00a0/g, " ");
}

/** Money as tools return it. */
export function moneyView(minor: number, currency: string) {
	return { amount: toDecimal(minor, currency), currency };
}
