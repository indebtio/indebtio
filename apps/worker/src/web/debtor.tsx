/** @jsxImportSource hono/jsx */
/**
 * The debt page at /d/<token>: what the other person sees. Anyone with the link
 * can read it and report abuse; answering needs the 6-digit code the creditor shared, after
 * which a 30-day cookie for this one link keeps it unlocked.
 */
import { Hono, type Context } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import {
	checkCode,
	findAccess,
	isLocked,
	MAX_FAILED_ATTEMPTS,
	type AccessRow,
} from "../core/access.ts";
import { today } from "../core/dates.ts";
import {
	balanceMinor,
	getDebtById,
	listEvents,
	OPEN_STATUSES,
	type DebtWithBalance,
} from "../core/debts.ts";
import { DomainError } from "../core/errors.ts";
import type { EventRow } from "../core/events.ts";
import { mayAnswer, network } from "../core/limits.ts";
import { formatMoney } from "../core/money.ts";
import { notifyUser, pushConfig, type PushMessage } from "../core/push.ts";
import { deliverWebhooks } from "../core/webhooks.ts";
import { listPayments, reportPayment, type PaymentRow } from "../core/payments.ts";
import { payDetails } from "../core/pay.ts";
import { ratedCurrencies } from "../core/rates.ts";
import {
	acknowledge,
	debtorMessage,
	dispute,
	installments,
	listMessages,
	listPlans,
	proposePlan,
	reportAbuse,
	type MessageRow,
	type PlanInterval,
	type PlanRow,
} from "../core/thread.ts";
import { logSecurity } from "../auth/log.ts";
import { signToken, verifyToken } from "../crypto.ts";
import { getUser, type User } from "../db/users.ts";
import { Layout, Row } from "./pages.tsx";
import { HowToPay } from "./pay.tsx";

type Ctx = Context<{ Bindings: Env }>;

const UNLOCK_TTL = 60 * 60 * 24 * 30; // 30 days

const ACTIONS = ["acknowledge", "payment", "plan", "dispute", "message", "abuse"] as const;
type Action = (typeof ACTIONS)[number];

const INTERVALS: Record<PlanInterval, string> = {
	monthly: "Every month",
	every_2_weeks: "Every 2 weeks",
	weekly: "Every week",
};

const DONE: Record<string, (creditor: string) => string> = {
	unlocked: () => "You can answer now.",
	acknowledge: () => "Thank you. Your confirmation is recorded.",
	payment: (creditor) => `Thank you. ${creditor} will confirm the payment when they see it.`,
	plan: (creditor) => `Your plan is sent. ${creditor} can accept or decline it.`,
	dispute: (creditor) => `Sent. ${creditor} will see what you wrote.`,
	message: () => "Your message is sent.",
	abuse: () => "Thank you for telling us. We'll look at it.",
};

export const debtor = new Hono<{ Bindings: Env }>();

// A debt page is private to whoever holds the link: never indexed or cached.
debtor.use(async (c, next) => {
	await next();
	c.header("X-Robots-Tag", "noindex, nofollow");
	c.header("Cache-Control", "private, no-store");
});

interface Loaded {
	token: string;
	access: AccessRow;
	debt: DebtWithBalance;
	creditor: User;
	unlocked: boolean;
}

// The cookie is signed for this link's token hash, so a new link (regenerate_access) needs the new code.
const unlockCookie = (access: AccessRow) => `__Host-indebtio-d-${access.id}`;
const unlockPurpose = (access: AccessRow) => `debt:${access.token_hash}`;

async function load(c: Ctx): Promise<Loaded | null> {
	const token = c.req.param("token") ?? "";
	const access = await findAccess(c.env.DB, token);
	const debt = access ? await getDebtById(c.env.DB, access.debt_id) : null;
	const creditor = debt ? await getUser(c.env.DB, debt.user_id) : null;
	if (!access || !debt || !creditor || debt.direction !== "owed_to_me") return null;
	const unlocked = Boolean(
		await verifyToken(
			c.env.SESSION_SECRET,
			unlockPurpose(access),
			getCookie(c, unlockCookie(access)),
		),
	);
	return { token, access, debt, creditor, unlocked };
}

async function render(
	c: Ctx,
	loaded: Loaded,
	extra: Partial<PageProps> = {},
	status: 200 | 400 | 429 = 200,
) {
	const db = c.env.DB;
	const [events, messages, plans, payments, currencies] = await Promise.all([
		listEvents(db, loaded.debt.id),
		listMessages(db, loaded.debt.id),
		listPlans(db, loaded.debt.id),
		listPayments(db, loaded.debt.id),
		ratedCurrencies(db, today()),
	]);
	return c.html(
		<DebtPage
			{...loaded}
			{...extra}
			events={events}
			messages={messages}
			plans={plans}
			payments={payments}
			currencies={currencies.includes(loaded.debt.currency) ? currencies : []}
		/>,
		status,
	);
}

function notFoundPage(c: Ctx) {
	return c.html(
		<Layout
			title="Page not found"
			visitor="debtor"
			heading="This page doesn't exist"
			lede="The link may be mistyped, the note may have been deleted, or there may be a new link. Ask the person who sent it."
		/>,
		404,
	);
}

debtor.get("/:token", async (c) => {
	const loaded = await load(c);
	if (!loaded) return notFoundPage(c);
	return render(c, loaded, { done: c.req.query("done") });
});

debtor.post("/:token/code", async (c) => {
	const ip = c.req.header("CF-Connecting-IP") ?? "local";
	const { success } = await c.env.AUTH_RATE_LIMIT.limit({ key: `code:${network(ip)}` });
	const loaded = await load(c);
	if (!loaded) return notFoundPage(c);
	if (!success) {
		return render(c, loaded, { codeError: "Too many attempts. Wait a minute and try again." }, 429);
	}
	const form = await c.req.formData();
	const code = form.get("code");
	const check = await checkCode(
		c.env.DB,
		loaded.access,
		loaded.token,
		typeof code === "string" ? code : "",
	);
	if (check === "ok") {
		const value = await signToken(
			c.env.SESSION_SECRET,
			unlockPurpose(loaded.access),
			{},
			UNLOCK_TTL,
		);
		setCookie(c, unlockCookie(loaded.access), value, {
			path: "/",
			secure: true,
			httpOnly: true,
			sameSite: "Lax",
			maxAge: UNLOCK_TTL,
		});
		return c.redirect(`/d/${loaded.token}?done=unlocked#answer`, 303);
	}
	if (check === "locked") logSecurity("debt_code_locked", { debtId: loaded.debt.id });
	const access = (await findAccess(c.env.DB, loaded.token)) ?? loaded.access;
	const left = MAX_FAILED_ATTEMPTS - access.failed_attempts;
	const codeError =
		check === "locked" || isLocked(access)
			? "Too many wrong codes. Answering is paused for an hour; you can still read this page."
			: `That code isn't right. ${left} ${left === 1 ? "try" : "tries"} left before answering pauses for an hour.`;
	return render(c, { ...loaded, access }, { codeError }, 400);
});

debtor.post("/:token/:action", async (c) => {
	const action = c.req.param("action") as Action;
	const loaded = await load(c);
	if (!loaded || !ACTIONS.includes(action)) return notFoundPage(c);
	// Reporting abuse needs no code: the person reported is the one who hands it out.
	if (!loaded.unlocked && action !== "abuse") return c.redirect(`/d/${loaded.token}#answer`, 303);
	const form = await c.req.formData();
	const values: Record<string, string> = {};
	for (const [key, value] of form) if (typeof value === "string") values[key] = value;
	const { debt } = loaded;
	const db = c.env.DB;
	if (!(await mayAnswer(c.env, debt.id, action === "abuse" ? "abuse" : "answer"))) {
		const message = "That's a lot in a short time, so this wasn't sent. Try again later.";
		return render(c, loaded, { formError: { action, message }, values }, 429);
	}
	try {
		switch (action) {
			case "acknowledge":
				if (values.confirm !== "yes") throw new DomainError("Tick the box to confirm.");
				await acknowledge(
					db,
					debt,
					values.fullName ?? "",
					confirmWording(debt),
					Number(values.balance || NaN),
				);
				break;
			case "payment":
				await reportPayment(db, debt, {
					amount: values.amount ?? "",
					currency: values.currency || undefined,
					paidOn: values.paidOn || undefined,
					note: values.note,
				});
				break;
			case "plan":
				await proposePlan(db, debt, {
					installment: values.installment ?? "",
					interval:
						values.interval && values.interval in INTERVALS
							? (values.interval as PlanInterval)
							: "monthly",
					startOn: values.startOn ?? "",
				});
				break;
			case "dispute":
				await dispute(db, debt, values.reason ?? "", values.amount || undefined);
				break;
			case "message":
				await debtorMessage(db, debt, values.message ?? "");
				break;
			case "abuse":
				await reportAbuse(db, debt, values.reason ?? "");
				break;
		}
	} catch (error) {
		if (!(error instanceof DomainError)) throw error;
		return render(c, loaded, { formError: { action, message: error.message }, values }, 400);
	}
	const news = notification(action, debt, values);
	if (news) {
		c.executionCtx.waitUntil(notifyUser(db, pushConfig(c.env), debt.user_id, news));
	}
	c.executionCtx.waitUntil(deliverWebhooks(db, c.env.LINK_KEY, { userId: debt.user_id }));
	if (action === "abuse" && c.env.OPERATOR_USER_ID) {
		c.executionCtx.waitUntil(
			notifyUser(db, pushConfig(c.env), c.env.OPERATOR_USER_ID, ABUSE_ALERT),
		);
	}
	return c.redirect(`/d/${loaded.token}?done=${action}`, 303);
});

/** For the operator. It names nobody, since it shows on a lock screen; the report is on /admin. */
const ABUSE_ALERT: PushMessage = {
	title: "New abuse report",
	body: "Reminders on that debt are paused. Tap to review it.",
	url: "/admin",
	tag: "abuse",
};

/** The push notification the creditor gets for what the other person did. Details wait in the briefing. */
function notification(
	action: Action,
	debt: DebtWithBalance,
	values: Record<string, string>,
): PushMessage | null {
	const name = debt.counterparty_name;
	const tag = `debt-${debt.id}`;
	const ask = "Ask your assistant what's new.";
	switch (action) {
		case "acknowledge":
			return { title: `${name} confirmed what they owe`, body: ask, tag };
		case "payment":
			return {
				title: `${name} says they've paid`,
				body: `${values.amount ?? ""} ${values.currency || debt.currency}. Confirm it with your assistant once you see it.`,
				tag,
			};
		case "plan":
			return { title: `${name} suggested a payment plan`, body: ask, tag };
		case "dispute":
			return { title: `${name} says something's wrong`, body: ask, tag };
		case "message":
			return { title: `New message from ${name}`, body: ask, tag };
		default:
			return null;
	}
}

/** The longest note, in characters, that fits beside the amount. */
const SHORT_NOTE = 20;

/** The exact sentence the debtor confirms; it is stored with the acknowledgment. */
function confirmWording(debt: DebtWithBalance): string {
	return `I confirm I owe ${formatMoney(balanceMinor(debt), debt.currency)}.`;
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

interface PageProps extends Loaded {
	events: EventRow[];
	messages: MessageRow[];
	plans: PlanRow[];
	payments: PaymentRow[];
	/** Currencies a payment can be in. Empty when only the debt's own will do. */
	currencies: string[];
	done?: string;
	codeError?: string;
	formError?: { action: Action; message: string };
	values?: Record<string, string>;
}

const longDate = new Intl.DateTimeFormat("en-GB", {
	day: "numeric",
	month: "long",
	year: "numeric",
	timeZone: "UTC",
});
const date = (iso: string) => longDate.format(new Date(`${iso.slice(0, 10)}T00:00:00Z`));

function DebtPage(props: PageProps) {
	const { debt, creditor, token, unlocked, access } = props;
	const money = (minor: number) => formatMoney(minor, debt.currency);
	const name = creditor.display_name;
	const balance = balanceMinor(debt);
	const open = OPEN_STATUSES.includes(debt.status);
	const v = props.values ?? {};
	const coin = !open ? "coin full" : debt.paid_minor > 0 ? "coin half" : "coin";
	const coinLabel = !open ? "closed" : debt.paid_minor > 0 ? "partly paid" : "not paid yet";
	const isOpen = (action: Action) => props.formError?.action === action || undefined;
	const errorFor = (action: Action) =>
		props.formError?.action === action && (
			<p class="notice error" role="alert">
				{props.formError.message}
			</p>
		);
	// A short note names the debt on the ledger line; a longer one gets its own paragraph.
	const shortNote = debt.note && debt.note.length <= SHORT_NOTE ? debt.note : null;
	const closedText: Record<string, string> = {
		settled: "This is settled. There's nothing more to do.",
		forgiven: `${name} has forgiven this. There's nothing more to do.`,
		written_off: "This has been closed. There's nothing more to do.",
	};

	return (
		<Layout
			title={`A note from ${name}`}
			visitor="debtor"
			heading={`A note from ${name}`}
			lede={`${name} keeps a note of money between you, and shared it with you here. Indebtio stores only the name ${name} gave you. No phone number, no email.`}
			below={
				<>
					<Plan {...props} money={money} />
					<History {...props} money={money} />
					<Row
						id="abuse-title"
						title="Report abuse"
						about={`If these notes are threatening or harassing, tell us. Reminders pause, and we'll read your report and what ${name} wrote here. ${name} can see that you reported it, but not what you write.`}
					>
						<details class="abuse" open={isOpen("abuse")}>
							<summary>Write a report</summary>
							<form method="post" action={`/d/${token}/abuse`} class="stack">
								{errorFor("abuse")}
								<div class="field">
									<label for="abuse-reason">What happened?</label>
									<textarea
										id="abuse-reason"
										name="reason"
										class="input"
										rows={3}
										maxlength={1000}
										required
									>
										{isOpen("abuse") && v.reason}
									</textarea>
								</div>
								<button type="submit" class="secondary wide">
									Report
								</button>
							</form>
						</details>
					</Row>
				</>
			}
		>
			{props.done && DONE[props.done] && (
				<p class="notice done" role="status">
					{DONE[props.done]!(name)}
				</p>
			)}
			<div class="debt-summary">
				<p class="ledger big">
					<span class={coin} role="img" aria-label={coinLabel} />
					<span class="ledger-name">{shortNote ?? "Money lent"}</span>
					<span class="ledger-amount">{money(open ? balance : debt.amount_minor)}</span>
				</p>
				<p class="hint">
					Lent {date(debt.lent_on)}
					{debt.due_on && ` · due ${date(debt.due_on)}`}
				</p>
				{debt.note && !shortNote && <p class="debt-note">{debt.note}</p>}
				{debt.paid_minor > 0 && (
					<dl class="facts">
						<div>
							<dt>Total</dt>
							<dd>{money(debt.amount_minor)}</dd>
						</div>
						<div>
							<dt>Paid</dt>
							<dd>{money(debt.paid_minor)}</dd>
						</div>
						<div>
							<dt>Left to pay</dt>
							<dd>{money(balance)}</dd>
						</div>
					</dl>
				)}
			</div>

			{!open && <p class="notice">{closedText[debt.status]}</p>}
			{debt.status === "disputed" && (
				<p class="notice">
					You've said something's wrong. {name} sees your reason and can reply here.
				</p>
			)}

			{open && !unlocked && (
				<section class="section" id="answer" aria-labelledby="code-title">
					<h2 id="code-title">Answer this note</h2>
					<p>
						To answer{payDetails(creditor) && " or see how to pay"}, enter the 6-digit code {name}{" "}
						gave you.
					</p>
					{props.codeError && (
						<p class="notice error" role="alert">
							{props.codeError}
						</p>
					)}
					{!isLocked(access) && (
						<form method="post" action={`/d/${token}/code`} class="stack">
							<div class="field">
								<label for="code">Code</label>
								<input
									id="code"
									name="code"
									class="input mono"
									inputmode="numeric"
									autocomplete="one-time-code"
									maxlength={7}
									required
								/>
							</div>
							<button type="submit" class="primary wide">
								Continue
							</button>
						</form>
					)}
				</section>
			)}

			{open && unlocked && <HowToPay debt={debt} creditor={creditor} />}

			{open && unlocked && (
				<section class="section answers" id="answer" aria-labelledby="answer-title">
					<h2 id="answer-title">Your answer</h2>

					<details open={isOpen("acknowledge")}>
						<summary>That's right</summary>
						<form method="post" action={`/d/${token}/acknowledge`} class="stack">
							<p class="hint">
								Confirm that you owe what's left to pay. Your name, the time and the amount are
								recorded.
							</p>
							{errorFor("acknowledge")}
							<input type="hidden" name="balance" value={balance} />
							<div class="field">
								<label for="fullName">Your full name</label>
								<input
									id="fullName"
									name="fullName"
									class="input"
									autocomplete="name"
									maxlength={120}
									required
									value={v.fullName}
								/>
							</div>
							<label class="check">
								<input type="checkbox" name="confirm" value="yes" required />
								<span>{confirmWording(debt)}</span>
							</label>
							<button type="submit" class="secondary wide">
								Confirm
							</button>
						</form>
					</details>

					<details open={isOpen("payment")}>
						<summary>I've paid</summary>
						<form method="post" action={`/d/${token}/payment`} class="stack">
							<p class="hint">Tell {name} about a payment. They'll confirm it when they see it.</p>
							{errorFor("payment")}
							<div class="field">
								<label for="pay-amount">
									{props.currencies.length ? "Amount" : `Amount (${debt.currency})`}
								</label>
								<input
									id="pay-amount"
									name="amount"
									class="input mono"
									inputmode="decimal"
									required
									value={isOpen("payment") && v.amount}
								/>
							</div>
							{props.currencies.length > 0 && (
								<div class="field">
									<label for="pay-currency">Currency</label>
									<select id="pay-currency" name="currency" class="input">
										{props.currencies.map((code) => (
											<option
												value={code}
												selected={code === (v.currency ?? debt.currency) || undefined}
											>
												{code}
											</option>
										))}
									</select>
									<p class="hint">
										Other currencies are converted at the European Central Bank's rate for that day.
									</p>
								</div>
							)}
							<div class="field">
								<label for="paidOn">Date paid</label>
								<input
									id="paidOn"
									name="paidOn"
									type="date"
									class="input"
									min={debt.lent_on}
									value={v.paidOn ?? today()}
								/>
							</div>
							<div class="field">
								<label for="pay-note">Note (optional)</label>
								<input
									id="pay-note"
									name="note"
									class="input"
									maxlength={280}
									placeholder="For example: bank transfer"
									value={v.note}
								/>
							</div>
							<button type="submit" class="secondary wide">
								Report payment
							</button>
						</form>
					</details>

					<details open={isOpen("plan")}>
						<summary>Suggest a plan</summary>
						<form method="post" action={`/d/${token}/plan`} class="stack">
							<p class="hint">Suggest paying in parts. {name} can accept or decline.</p>
							{errorFor("plan")}
							<div class="field">
								<label for="installment">Each payment ({debt.currency})</label>
								<input
									id="installment"
									name="installment"
									class="input mono"
									inputmode="decimal"
									required
									value={v.installment}
								/>
							</div>
							<div class="field">
								<label for="interval">How often</label>
								<select id="interval" name="interval" class="input">
									{(Object.keys(INTERVALS) as PlanInterval[]).map((key) => (
										<option value={key} selected={v.interval === key || undefined}>
											{INTERVALS[key]}
										</option>
									))}
								</select>
							</div>
							<div class="field">
								<label for="startOn">First payment</label>
								<input
									id="startOn"
									name="startOn"
									type="date"
									class="input"
									required
									min={today()}
									value={v.startOn}
								/>
							</div>
							<button type="submit" class="secondary wide">
								Suggest plan
							</button>
						</form>
					</details>

					<details open={isOpen("dispute")}>
						<summary>Something's wrong</summary>
						<form method="post" action={`/d/${token}/dispute`} class="stack">
							<p class="hint">Say what's wrong. {name} sees it and can reply here.</p>
							{errorFor("dispute")}
							<div class="field">
								<label for="reason">What's wrong?</label>
								<textarea
									id="reason"
									name="reason"
									class="input"
									rows={4}
									maxlength={1000}
									required
								>
									{isOpen("dispute") && v.reason}
								</textarea>
							</div>
							<div class="field">
								<label for="dispute-amount">Amount you disagree with (optional)</label>
								<input
									id="dispute-amount"
									name="amount"
									class="input mono"
									inputmode="decimal"
									aria-describedby="dispute-amount-hint"
									value={isOpen("dispute") && v.amount}
								/>
								<p class="hint" id="dispute-amount-hint">
									Leave it empty if you disagree with all of it.
								</p>
							</div>
							<button type="submit" class="secondary wide">
								Send
							</button>
						</form>
					</details>

					<details open={isOpen("message")}>
						<summary>Send a message</summary>
						<form method="post" action={`/d/${token}/message`} class="stack">
							{errorFor("message")}
							<div class="field">
								<label for="message">Message to {name}</label>
								<textarea
									id="message"
									name="message"
									class="input"
									rows={4}
									maxlength={1000}
									required
								>
									{v.message}
								</textarea>
							</div>
							<button type="submit" class="secondary wide">
								Send message
							</button>
						</form>
					</details>
				</section>
			)}
		</Layout>
	);
}

type WithMoney = PageProps & { money: (minor: number) => string };

const INSTALLMENT_STATUS = {
	paid: "paid",
	partly_paid: "partly paid",
	due: "due",
	overdue: "late",
};

function Plan(props: WithMoney) {
	const { debt, plans, payments, money } = props;
	const accepted = plans.find((p) => p.status === "accepted");
	const proposed = plans.find((p) => p.status === "proposed");
	if (!accepted && !proposed) return null;
	return (
		<Row id="plan-title" title="Payment plan">
			{proposed && (
				<p class="hint">
					You suggested {money(proposed.installment_minor)},{" "}
					{INTERVALS[proposed.interval].toLowerCase()}, from {date(proposed.start_on)}. Waiting for
					an answer.
				</p>
			)}
			{accepted && (
				<ol class="installments">
					{installments(accepted, debt, payments).map((i) => (
						<li class={i.status}>
							<span>{date(i.dueOn)}</span>
							<span class="num">{money(i.amountMinor)}</span>
							<span class="installment-status">{INSTALLMENT_STATUS[i.status]}</span>
						</li>
					))}
				</ol>
			)}
		</Row>
	);
}

/** The timeline and the messages, oldest first, in neutral words. */
function History(props: WithMoney) {
	const { events, messages, money, creditor } = props;
	const items: { at: string; who?: string; text: string }[] = [];
	for (const e of events) {
		const text = eventText(e, money, creditor.display_name);
		if (text) items.push({ at: e.created_at, text });
	}
	for (const message of messages) {
		if (message.kind === "plan") continue; // shown as the plan event
		items.push({
			at: message.created_at,
			who: message.author === "creditor" ? creditor.display_name : "You",
			text: message.body,
		});
	}
	items.sort((a, b) => a.at.localeCompare(b.at));
	const when = new Intl.DateTimeFormat("en-GB", {
		day: "numeric",
		month: "short",
		year: "numeric",
		timeZone: creditor.timezone ?? "UTC",
	});
	return (
		<Row id="history-title" title="What's happened">
			<ol class="history">
				{items.map((item) => (
					<li class={item.who ? "message" : "event"}>
						<time datetime={item.at}>{when.format(new Date(item.at))}</time>
						<div>
							{item.who && <strong>{item.who}</strong>}
							<p>{item.text}</p>
						</div>
					</li>
				))}
			</ol>
		</Row>
	);
}

const CLOSED_TEXT: Record<string, string> = {
	settled: "Settled",
	forgiven: "Forgiven",
	written_off: "Closed",
};

function eventText(e: EventRow, money: (minor: number) => string, creditor: string): string | null {
	const p = JSON.parse(e.payload) as Record<string, unknown>;
	const amount = (key: string) => money(Number(p[key] ?? 0));
	const paid = typeof p.paid === "string" ? ` (${p.paid})` : "";
	const why = typeof p.reason === "string" && p.reason ? `: ${p.reason}` : "";
	switch (e.type) {
		case "created":
			return `${creditor} noted ${amount("amountMinor")}`;
		case "amount_added":
			return `${amount("amountMinor")} added${why}`;
		case "amount_corrected":
			return `Total corrected to ${amount("toMinor")}${why}`;
		case "payment_recorded":
		case "payment_confirmed":
			return `Payment of ${amount("amountMinor")}${paid}`;
		case "payment_reported":
			return `You reported a payment of ${amount("amountMinor")}${paid}`;
		case "payment_rejected":
			return `Reported payment of ${amount("amountMinor")} not confirmed${why}`;
		case "payment_undone":
			return `Payment of ${amount("amountMinor")} taken back${why}`;
		case "reopened":
			return "Open again";
		case "acknowledged":
			return `${String(p.fullName)} confirmed owing ${amount("balanceMinor")}`;
		case "plan_proposed":
			return "You suggested a payment plan";
		case "plan_accepted":
			return `${creditor} accepted the payment plan`;
		case "plan_declined":
			return `${creditor} declined the payment plan`;
		case "disputed":
			return "You said something's wrong";
		case "dispute_resolved":
			return "The disagreement was resolved";
		case "closed":
			return CLOSED_TEXT[String(p.outcome)] ?? null;
		default:
			return null;
	}
}
