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

/** Checks a time of day like 09:00 and returns it as HH:MM. */
export function clockTime(value: string, label = "time"): string {
	const match = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(value.trim());
	if (!match) throw new DomainError(`The ${label} must be a time like 09:00.`);
	return `${match[1]!.padStart(2, "0")}:${match[2]}`;
}

/** The wall-clock date and time of an instant in a timezone. */
export function localDateTime(instant: Date, timeZone: string): { date: string; time: string } {
	const parts = Object.fromEntries(
		new Intl.DateTimeFormat("en-CA", {
			timeZone,
			year: "numeric",
			month: "2-digit",
			day: "2-digit",
			hour: "2-digit",
			minute: "2-digit",
			hourCycle: "h23",
		})
			.formatToParts(instant)
			.map((p) => [p.type, p.value]),
	);
	return {
		date: `${parts.year}-${parts.month}-${parts.day}`,
		time: `${parts.hour}:${parts.minute}`,
	};
}

/**
 * The instant when it's `time` on `date` in `timeZone`, as an ISO string.
 * Tries the zone's offsets from either side of the day; on a daylight-saving
 * change, a repeated time takes the first one and a skipped time lands just after.
 */
export function zonedInstant(date: string, time: string, timeZone: string): string {
	const wanted = Date.parse(`${date}T${time}:00Z`);
	const offsetAt = (instant: number) => {
		const local = localDateTime(new Date(instant), timeZone);
		return Date.parse(`${local.date}T${local.time}:00Z`) - instant;
	};
	const candidates = [
		wanted - offsetAt(wanted - 12 * 3_600_000),
		wanted - offsetAt(wanted + 12 * 3_600_000),
	];
	const exact = candidates.filter((c) => c + offsetAt(c) === wanted);
	return new Date(exact.length ? Math.min(...exact) : Math.max(...candidates)).toISOString();
}
