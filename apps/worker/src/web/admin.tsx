/** @jsxImportSource hono/jsx */
/**
 * /admin: the operator reviews abuse reports. Cloudflare Access guards it and
 * src/auth/access.ts checks its token; to anyone else the page doesn't exist.
 */
import { Hono, type Context } from "hono";
import { operatorEmail } from "../auth/access.ts";
import {
	listReportedAccounts,
	REPORTS_TO_BLOCK,
	reviewReport,
	setBlocked,
	type ReportedAccount,
	type ReportedDebt,
} from "../core/abuse.ts";
import { DomainError } from "../core/errors.ts";
import { productCounts, type ProductCount } from "../core/stats.ts";
import { Layout } from "./pages.tsx";

type AdminEnv = { Bindings: Env; Variables: { operator: string } };

export const admin = new Hono<AdminEnv>();

admin.use(async (c, next) => {
	const operator = await operatorEmail(c.req.raw, c.env);
	if (!operator) return c.notFound();
	c.set("operator", operator);
	await next();
	c.header("Cache-Control", "private, no-store");
});

async function page(c: Context<AdminEnv>, error?: string) {
	const [accounts, counts] = await Promise.all([
		listReportedAccounts(c.env.DB),
		productCounts(c.env.DB),
	]);
	return c.html(
		<AdminPage accounts={accounts} counts={counts} operator={c.get("operator")} error={error} />,
		error ? 409 : 200,
	);
}

admin.get("/", (c) => page(c));

admin.post("/review", async (c) => {
	const form = await c.req.formData();
	const decision = form.get("decision");
	const debtId = form.get("debtId");
	const reportedAt = form.get("reportedAt");
	if (
		(decision !== "dismiss" && decision !== "uphold") ||
		typeof debtId !== "string" ||
		typeof reportedAt !== "string"
	) {
		return c.text("Bad request", 400);
	}
	try {
		await reviewReport(c.env.DB, debtId, reportedAt, decision);
	} catch (error) {
		if (!(error instanceof DomainError)) throw error;
		return page(c, error.message);
	}
	return c.redirect("/admin", 303);
});

admin.post("/block", async (c) => {
	const form = await c.req.formData();
	const userId = form.get("userId");
	const block = form.get("block");
	if (typeof userId !== "string" || (block !== "yes" && block !== "no")) {
		return c.text("Bad request", 400);
	}
	await setBlocked(c.env.DB, userId, block === "yes");
	return c.redirect("/admin", 303);
});

const formatter = new Intl.DateTimeFormat("en-GB", {
	day: "numeric",
	month: "short",
	year: "numeric",
	timeZone: "UTC",
});
const date = (iso: string) => formatter.format(new Date(iso));

function AdminPage(props: {
	accounts: ReportedAccount[];
	counts: ProductCount[];
	operator: string;
	error?: string;
}) {
	const waiting = props.accounts.reduce((sum, a) => sum + a.waiting, 0);
	return (
		<Layout title="Abuse reports">
			<h1>Abuse reports</h1>
			<p class="lede">
				{waiting === 0
					? "Nothing is waiting for review."
					: `${waiting} ${waiting === 1 ? "debt is" : "debts are"} waiting for review.`}
			</p>
			{props.error && (
				<p class="notice error" role="alert">
					{props.error}
				</p>
			)}
			{props.accounts.map((account) => (
				<Account account={account} />
			))}
			<section class="section" aria-labelledby="counts-title">
				<h2 id="counts-title">In use</h2>
				<dl class="facts">
					{props.counts.map((count) => (
						<div>
							<dt>{count.label}</dt>
							<dd>
								{count.total} <span class="hint">({count.recent} in 30 days)</span>
							</dd>
						</div>
					))}
				</dl>
				<p class="hint">Deleted accounts and debts aren't counted.</p>
			</section>
			<p class="hint">
				Signed in as {props.operator}. Only read what you need to judge a report. An account with{" "}
				{REPORTS_TO_BLOCK} debts waiting can't make new debt pages until they're reviewed.
			</p>
		</Layout>
	);
}

function Account({ account }: { account: ReportedAccount }) {
	const blocked = Boolean(account.blockedAt);
	return (
		<section class="section" aria-labelledby={`account-${account.userId}`}>
			<h2 id={`account-${account.userId}`}>{account.name}</h2>
			<p class="hint">
				Account since {date(account.since)}.{" "}
				{account.blockedAt
					? `Blocked from new debt pages since ${date(account.blockedAt)}.`
					: account.waiting >= REPORTS_TO_BLOCK
						? "Can't make new debt pages until these are reviewed."
						: ""}
			</p>
			{account.debts.map((debt) => (
				<Report debt={debt} />
			))}
			<form method="post" action="/admin/block">
				<input type="hidden" name="userId" value={account.userId} />
				<button type="submit" name="block" value={blocked ? "no" : "yes"} class="secondary wide">
					{blocked ? "Unblock this account" : "Block new debt pages"}
				</button>
			</form>
		</section>
	);
}

function Report({ debt }: { debt: ReportedDebt }) {
	return (
		<details open={!debt.reviewedAt || undefined}>
			<summary>
				{debt.reviewedAt
					? `Reviewed ${date(debt.reviewedAt)}, reminders stay paused`
					: `Reported ${date(debt.reportedAt)}`}
			</summary>
			<div class="stack">
				<h3>What was reported</h3>
				<ul>
					{debt.reports.map((r) => (
						<li>
							{r.reason} <span class="hint">({date(r.at)})</span>
						</li>
					))}
				</ul>
				<h3>What the account wrote</h3>
				<ul>
					{debt.note && <li>Note: {debt.note}</li>}
					{debt.written.map((w) => (
						<li>
							{w.kind}: {w.text} <span class="hint">({date(w.at)})</span>
						</li>
					))}
					{!debt.note && !debt.written.length && <li>Nothing.</li>}
				</ul>
				{!debt.reviewedAt && (
					<form method="post" action="/admin/review" class="stack">
						<input type="hidden" name="debtId" value={debt.debtId} />
						<input type="hidden" name="reportedAt" value={debt.reportedAt} />
						<button type="submit" name="decision" value="uphold" class="primary wide">
							Keep reminders paused
						</button>
						<button type="submit" name="decision" value="dismiss" class="secondary wide">
							No problem, let reminders resume
						</button>
					</form>
				)}
			</div>
		</details>
	);
}
