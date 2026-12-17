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

/** Parses "2000", "2000.5" or "2,000.50" into minor units. Throws a DomainError if invalid. */
export function toMinor(amount: string, currency: string): number {
	const digits = minorDigits(currency);
	const clean = amount.trim().replaceAll(",", "").replaceAll(" ", "");
	const match = /^(\d+)(?:\.(\d+))?$/.exec(clean);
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
