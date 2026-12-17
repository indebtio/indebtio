import { DomainError } from "./errors.ts";

/** Checks a calendar date in ISO 8601 form (2026-12-17) and returns it. */
export function isoDate(value: string, label = "date"): string {
	const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
	const date = match ? new Date(`${value}T00:00:00Z`) : null;
	if (!date || Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
		throw new DomainError(`The ${label} must be a date like 2026-12-17.`);
	}
	return value;
}

/** Today's date where the user is (their timezone), as YYYY-MM-DD. */
export function today(timeZone?: string | null): string {
	// en-CA formats dates as YYYY-MM-DD.
	return new Intl.DateTimeFormat("en-CA", { timeZone: timeZone ?? "UTC" }).format(new Date());
}

/** Adds days, weeks or months to an ISO date. Month ends clamp (31 Jan + 1 month = 28/29 Feb). */
export function addInterval(date: string, unit: "day" | "month", count: number): string {
	const d = new Date(`${date}T00:00:00Z`);
	if (unit === "day") {
		d.setUTCDate(d.getUTCDate() + count);
		return d.toISOString().slice(0, 10);
	}
	const day = d.getUTCDate();
	d.setUTCDate(1);
	d.setUTCMonth(d.getUTCMonth() + count);
	const lastDay = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
	d.setUTCDate(Math.min(day, lastDay));
	return d.toISOString().slice(0, 10);
}
