import { env } from "cloudflare:workers";
import { expect, it } from "vite-plus/test";
import { addInterval } from "../src/core/dates.ts";
import { runDueReminders } from "../src/core/reminders.ts";
import { Browser, callTool, connectSession, toolError } from "./helpers.ts";

async function setUp(name: string) {
	const session = await connectSession(name, ["read", "write"]);
	await callTool(session.token, "update_account", {
		homeCurrency: "EUR",
		country: "IE",
		timezone: "Europe/Dublin",
	});
	const created = await callTool(session.token, "create_debt", {
		direction: "owed_to_me",
		counterpartyName: "Tom",
		amount: "200",
		note: "Concert tickets",
	});
	return {
		...session,
		debtId: created.debt.id as string,
		link: created.share.link as string,
		today: created.now.today as string,
	};
}

const nextAt = async (debtId: string) =>
	(await env.DB.prepare(
		"SELECT next_at, status FROM reminders WHERE debt_id = ? ORDER BY created_at DESC",
	)
		.bind(debtId)
		.first<{ next_at: string | null; status: string }>())!;
/** Runs the cron at `now`, keeping only one user's notifications (tests share the database). */
const run = async (userId: string, now: Date) =>
	(await runDueReminders(env.DB, now)).filter((d) => d.userId === userId);
const after = (iso: string, minutes = 1) => new Date(Date.parse(iso) + minutes * 60_000);
const message = "Hi Tom, a gentle reminder about the concert tickets: {link}";

it("enforces the reminder rules", async () => {
	const { token, today } = await setUp("Emma");
	const tomorrow = addInterval(today, "day", 1);
	const base = { person: "Tom", message, on: tomorrow };
	expect(await toolError(token, "schedule_reminder", { ...base, message: "Pay up" })).toContain(
		"{link}",
	);
	expect(await toolError(token, "schedule_reminder", { ...base, time: "22:30" })).toContain(
		"08:00 and 21:00",
	);
	expect(
		await toolError(token, "schedule_reminder", { ...base, on: addInterval(today, "day", -1) }),
	).toContain("has passed");
	expect(
		await toolError(token, "schedule_reminder", { ...base, repeat: { every: "days", count: 3 } }),
	).toBeTruthy();

	const scheduled = await callTool(token, "schedule_reminder", {
		...base,
		repeat: { every: "month" },
	});
	expect(scheduled.reminder).toMatchObject({
		counterpartyName: "Tom",
		repeat: "every month",
		stopAfter: "until paid",
		status: "active",
		next: { date: tomorrow, time: "09:00", timeZone: "Europe/Dublin" },
	});
	expect(scheduled.nextSteps.join(" ")).toContain("Turn on notifications");
	expect(await toolError(token, "schedule_reminder", base)).toContain("already has a reminder");

	// The account says whether notifications are on.
	expect((await callTool(token, "get_account")).notificationDevices).toBe(0);
});

it("fires when due, then waits for the user to send it", async () => {
	const { token, browser, debtId, link, today, userId } = await setUp("Jack");
	await callTool(token, "schedule_reminder", {
		person: "Tom",
		message,
		on: addInterval(today, "day", 1),
		time: "18:30",
		repeat: { every: "month" },
	});
	const { next_at: first } = await nextAt(debtId);
	expect(await run(userId, new Date(Date.parse(first!) - 60_000))).toEqual([]);

	const [due] = await run(userId, after(first!));
	expect(due!.message).toMatchObject({
		title: "Time to nudge Tom",
		body: "About EUR 200.00. Tap to send your message.",
	});
	const nudgePath = due!.message.url!;
	// It moved on a month, so running again does nothing.
	expect((await nextAt(debtId)).next_at).toBe(
		new Date(
			Date.parse(first!) +
				(Date.parse(addInterval(first!.slice(0, 10), "month", 1)) -
					Date.parse(first!.slice(0, 10))),
		).toISOString(),
	);
	expect(await run(userId, after(first!, 2))).toEqual([]);

	// The briefing has the message with the real link, and says what to do.
	const briefing = await callTool(token, "get_briefing");
	expect(briefing.remindersDue).toHaveLength(1);
	expect(briefing.remindersDue[0].text).toBe(message.replace("{link}", link));
	expect(briefing.nextSteps[0]).toContain("mark_reminder_sent");

	// The share page shows it to its owner only.
	const page = await (await browser.fetch(nudgePath)).text();
	expect(page).toContain("Time to nudge Tom");
	expect(page).toContain(link);
	expect(page).toContain("I&#39;ve sent it");
	expect((await new Browser().fetch(nudgePath)).headers.get("Location")).toContain("/login?next=");

	const sent = await browser.fetch(`${nudgePath}/sent`, { method: "POST" });
	expect(sent.status).toBe(303);
	expect(await (await browser.fetch(nudgePath)).text()).toContain("Marked as sent.");
	expect((await callTool(token, "get_briefing")).remindersDue).toEqual([]);
	expect(await toolError(token, "mark_reminder_sent", { person: "Tom" })).toContain(
		"no reminder waiting",
	);
});

it("never nudges twice in 7 days, pauses on a dispute, and ends when the debt closes", async () => {
	const { token, debtId, today, userId } = await setUp("Grace");
	await callTool(token, "schedule_reminder", {
		person: "Tom",
		message,
		on: addInterval(today, "day", 1),
	});
	const { next_at: first } = await nextAt(debtId);
	await run(userId, after(first!));
	expect(await nextAt(debtId)).toEqual({ next_at: null, status: "ended" }); // a one-off

	// A new reminder can't be sooner than 7 days after the last one.
	const tooSoon = await toolError(token, "schedule_reminder", {
		person: "Tom",
		message,
		on: addInterval(today, "day", 3),
	});
	expect(tooSoon).toContain("at most one reminder per debt every 7 days");
	await callTool(token, "schedule_reminder", {
		person: "Tom",
		message,
		on: addInterval(today, "day", 9),
		repeat: { every: "week" },
	});

	// While disputed it doesn't fire; it checks again the next day.
	await env.DB.prepare("UPDATE debts SET status = 'disputed' WHERE id = ?").bind(debtId).run();
	const { next_at: second } = await nextAt(debtId);
	expect(await run(userId, after(second!))).toEqual([]);
	expect(Date.parse((await nextAt(debtId)).next_at!)).toBeGreaterThan(Date.parse(second!));
	expect((await callTool(token, "list_reminders")).reminders[0]).toMatchObject({
		status: "paused",
		pausedBecause: "the debt is disputed",
	});

	// Closed debts end their reminders.
	await env.DB.prepare("UPDATE debts SET status = 'open' WHERE id = ?").bind(debtId).run();
	await callTool(token, "close_debt", { person: "Tom", outcome: "forgiven" });
	const { next_at: third } = await nextAt(debtId);
	expect(await run(userId, after(third!))).toEqual([]);
	expect((await nextAt(debtId)).status).toBe("ended");
});

it("changes and cancels reminders", async () => {
	const { token, debtId, today } = await setUp("Olivia");
	await callTool(token, "schedule_reminder", {
		person: "Tom",
		message,
		on: addInterval(today, "day", 2),
	});
	const changed = await callTool(token, "update_reminder", {
		person: "Tom",
		time: "10:15",
		repeat: { every: "days", count: 14 },
	});
	expect(changed.reminder).toMatchObject({ time: "10:15", repeat: "every 14 days" });
	expect(changed.reminder.next.date).toBe(addInterval(today, "day", 2));
	const cancelled = await callTool(token, "update_reminder", { person: "Tom", cancel: true });
	expect(cancelled.reminder.status).toBe("cancelled");
	expect((await nextAt(debtId)).next_at).toBeNull();
	// With it cancelled, a new one can be scheduled.
	await callTool(token, "schedule_reminder", {
		person: "Tom",
		message,
		on: addInterval(today, "day", 2),
	});
});

it("reminds the user about money they owe, with a note instead of a link", async () => {
	const { token, today, userId } = await setUp("Jack Byrne");
	await callTool(token, "create_debt", {
		direction: "owed_by_me",
		counterpartyName: "Sarah",
		amount: "40",
	});
	expect(
		await toolError(token, "schedule_reminder", {
			person: "Sarah",
			message: "Pay {link}",
			on: addInterval(today, "day", 1),
		}),
	).toContain("no debt page");
	await callTool(token, "schedule_reminder", {
		person: "Sarah",
		message: "Pay Sarah back for dinner",
		on: addInterval(today, "day", 1),
	});
	const row = await env.DB.prepare(
		"SELECT r.next_at FROM reminders r JOIN debts d ON d.id = r.debt_id WHERE d.counterparty_name = 'Sarah' AND r.status = 'active'",
	).first<{ next_at: string }>();
	const due = (await run(userId, after(row!.next_at))).filter((d) =>
		d.message.title.includes("Sarah"),
	);
	expect(due[0]!.message.title).toBe("Reminder: you owe Sarah EUR 40.00");
});
