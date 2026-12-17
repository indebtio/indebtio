import { expect, it } from "vite-plus/test";
import { addInterval, localDateTime, zonedInstant } from "../src/core/dates.ts";

it("finds the instant for a local time, across daylight saving", () => {
	expect(zonedInstant("2026-07-01", "09:00", "Europe/Dublin")).toBe("2026-07-01T08:00:00.000Z");
	expect(zonedInstant("2026-12-01", "09:00", "Europe/Dublin")).toBe("2026-12-01T09:00:00.000Z");
	expect(zonedInstant("2026-12-01", "09:00", "America/New_York")).toBe("2026-12-01T14:00:00.000Z");
	expect(zonedInstant("2027-03-14", "09:00", "America/New_York")).toBe("2027-03-14T13:00:00.000Z");
	// 02:30 doesn't exist on 14 March 2027 in New York; it lands just after the change.
	expect(
		localDateTime(
			new Date(zonedInstant("2027-03-14", "02:30", "America/New_York")),
			"America/New_York",
		).time,
	).toBe("03:30");
});

it("adds months without running past the end of a month", () => {
	expect(addInterval("2027-01-31", "month", 1)).toBe("2027-02-28");
	expect(addInterval("2027-01-31", "month", 2)).toBe("2027-03-31");
});
