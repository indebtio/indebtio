/** @jsxImportSource hono/jsx */
import { env } from "cloudflare:workers";
import type { ApiKey } from "../db/api-keys.ts";
import type { ConsentDescription } from "@cloudflare/workers-oauth-provider";
import { raw } from "hono/html";
import type { Child } from "hono/jsx";
import type { PasskeyInfo, User } from "../db/users.ts";
import { payDetails } from "../core/pay.ts";
import { HOST, SITE_URL, SUPPORT_EMAIL } from "../site.ts";

// Hono's JSX escapes every interpolated value, which matters on the consent
// page: client names and scopes come from whoever registered the client.

/** The app that sent the user here, when they arrive from an assistant's sign-in. */
export type ConnectingClient = { name: string; domain?: string };

/** packages/brand/wordmark.svg: the coin and INDEBTIO, as outlines. */
export function Wordmark(props: { href?: string }) {
	const svg = (
		<svg viewBox="10 8 316 48" role="img" aria-label="Indebtio">
			<g class="coin-halves">
				<path d="M30 8A20 20 0 0 0 30 48Z" />
				<path d="M34 16A20 20 0 0 1 34 56Z" />
			</g>
			<path d="M83.13 49.75L73.88 49.75L73.88 14.25L83.13 14.25L83.13 49.75ZM98.42 49.75L89.84 49.75L89.84 14.25L98.06 14.25L110.98 30.73Q111.34 31.15 111.93 31.92Q112.53 32.7 113.1 33.5Q113.66 34.3 113.92 34.76L113.92 34.76L114.18 34.71Q114.18 33.58 114.18 32.52Q114.18 31.46 114.18 30.73L114.18 30.73L114.18 14.25L122.76 14.25L122.76 49.75L114.59 49.75L100.9 32.39Q100.23 31.56 99.64 30.68Q99.04 29.8 98.68 29.24L98.68 29.24L98.42 29.29Q98.42 30.11 98.42 30.97Q98.42 31.82 98.42 32.39L98.42 32.39L98.42 49.75ZM144.31 49.75L129.48 49.75L129.48 14.25L144.31 14.25Q150.09 14.25 154.1 16.16Q158.1 18.07 160.2 21.98Q162.29 25.88 162.29 31.97L162.29 31.97Q162.29 38.02 160.2 41.97Q158.1 45.93 154.1 47.84Q150.09 49.75 144.31 49.75L144.31 49.75ZM138.73 21.48L138.73 42.52L144.2 42.52Q146.37 42.52 147.98 41.9Q149.58 41.28 150.66 40.09Q151.75 38.9 152.26 37.14Q152.78 35.38 152.78 33.11L152.78 33.11L152.78 30.94Q152.78 28.62 152.26 26.86Q151.75 25.1 150.66 23.91Q149.58 22.72 147.98 22.1Q146.37 21.48 144.2 21.48L144.2 21.48L138.73 21.48ZM197.22 49.75L167.56 49.75L167.56 14.25L196.86 14.25L196.86 21.48L176.81 21.48L176.81 28.15L194.33 28.15L194.33 35.23L176.81 35.23L176.81 42.52L197.22 42.52L197.22 49.75ZM224.4 49.75L202.54 49.75L202.54 14.25L224.25 14.25Q226.99 14.25 229.21 15.34Q231.43 16.42 232.75 18.38Q234.06 20.35 234.06 22.98L234.06 22.98Q234.06 25.31 233.26 26.96Q232.46 28.62 231.15 29.65Q229.83 30.68 228.17 31.2L228.17 31.2L228.17 31.41Q230.09 31.82 231.64 32.88Q233.19 33.94 234.09 35.75Q234.99 37.55 234.99 40.14L234.99 40.14Q234.99 43.19 233.55 45.33Q232.1 47.48 229.72 48.61Q227.35 49.75 224.4 49.75L224.4 49.75ZM211.79 34.92L211.79 42.62L221.87 42.62Q223.52 42.62 224.53 41.64Q225.54 40.66 225.54 38.64L225.54 38.64Q225.54 37.55 225.1 36.7Q224.66 35.85 223.81 35.38Q222.95 34.92 221.71 34.92L221.71 34.92L211.79 34.92ZM211.79 21.12L211.79 28.36L221.04 28.36Q222.18 28.36 222.98 27.89Q223.78 27.43 224.22 26.6Q224.66 25.77 224.66 24.64L224.66 24.64Q224.66 22.98 223.68 22.05Q222.7 21.12 221.2 21.12L221.2 21.12L211.79 21.12ZM258.14 49.75L248.9 49.75L248.9 21.85L237.37 21.85L237.37 14.25L269.67 14.25L269.67 21.85L258.14 21.85L258.14 49.75ZM283.1 49.75L273.85 49.75L273.85 14.25L283.1 14.25L283.1 49.75ZM306.87 50.37L306.87 50.37Q301.03 50.37 296.87 48.33Q292.71 46.29 290.49 42.21Q288.27 38.12 288.27 31.97L288.27 31.97Q288.27 25.82 290.49 21.77Q292.71 17.71 296.87 15.67Q301.03 13.63 306.87 13.63L306.87 13.63Q312.71 13.63 316.87 15.67Q321.03 17.71 323.25 21.77Q325.48 25.82 325.48 31.97L325.48 31.97Q325.48 38.12 323.25 42.21Q321.03 46.29 316.87 48.33Q312.71 50.37 306.87 50.37ZM306.87 43.14L306.87 43.14Q309.1 43.14 310.8 42.46Q312.51 41.79 313.67 40.5Q314.83 39.21 315.4 37.35Q315.97 35.49 315.97 33.16L315.97 33.16L315.97 30.89Q315.97 28.51 315.4 26.65Q314.83 24.79 313.67 23.5Q312.51 22.21 310.8 21.54Q309.1 20.86 306.87 20.86L306.87 20.86Q304.6 20.86 302.89 21.54Q301.19 22.21 300.05 23.5Q298.92 24.79 298.35 26.65Q297.78 28.51 297.78 30.89L297.78 30.89L297.78 33.16Q297.78 35.49 298.35 37.35Q298.92 39.21 300.05 40.5Q301.19 41.79 302.89 42.46Q304.6 43.14 306.87 43.14Z" />
		</svg>
	);
	return props.href ? (
		<a class="wordmark" href={props.href}>
			{svg}
		</a>
	) : (
		<span class="wordmark">{svg}</span>
	);
}

/** Who is looking, which decides the links in the header. */
type Visitor = "flow" | "account" | "debtor" | "anyone";

function Nav({ visitor }: { visitor: Visitor }) {
	if (visitor === "flow") return null;
	return (
		<nav aria-label="Main">
			{visitor === "debtor" ? (
				<a href={SITE_URL} class="nav-key">
					What is Indebtio?
				</a>
			) : (
				<>
					<a href={`${SITE_URL}/#how`}>How it works</a>
					<a href={`${SITE_URL}/#connect`}>Add to your assistant</a>
					{visitor === "account" ? (
						<form method="post" action="/auth/logout">
							<button type="submit" class="secondary">
								Sign out
							</button>
						</form>
					) : (
						<a href="/account" class="nav-key">
							Your account
						</a>
					)}
				</>
			)}
		</nav>
	);
}

/**
 * The page frame, shared with indebtio.com (the classes are in packages/brand/brand.css).
 * The title sits on green. With `rows`, the page continues on paper in full-width rows;
 * otherwise its one task lies beside the title on a sheet of paper. `below` follows the
 * sheet, on paper. During a sign-in or consent flow ("flow") the wordmark is not a link
 * and there is no navigation, so nobody leaves the flow by accident.
 */
export function Layout(props: {
	title: string;
	heading: Child;
	lede?: Child;
	visitor?: Visitor;
	rows?: boolean;
	below?: Child;
	/** Extra scripts from /js, loaded deferred. */
	scripts?: string[];
	children?: Child;
}) {
	const visitor = props.visitor ?? "anyone";
	const head = (
		<div class="page-title" data-title>
			<h1>{props.heading}</h1>
			{props.lede && <p>{props.lede}</p>}
		</div>
	);
	return (
		<>
			{raw("<!DOCTYPE html>")}
			<html lang="en">
				<head>
					<meta charset="utf-8" />
					<meta name="viewport" content="width=device-width, initial-scale=1" />
					<meta name="robots" content="noindex" />
					<meta name="referrer" content="same-origin" />
					<meta name="theme-color" content="#002b1f" />
					<title>{`${props.title} · Indebtio`}</title>
					<link rel="icon" href="/favicon.ico" sizes="48x48" />
					<link rel="icon" href="/favicon.svg" type="image/svg+xml" />
					<link rel="apple-touch-icon" href="/apple-touch-icon.png" />
					<link
						rel="preload"
						href="/brand/fonts/ibm-plex-sans-latin-400-normal.woff2"
						as="font"
						type="font/woff2"
						crossorigin=""
					/>
					<link rel="stylesheet" href="/brand/brand.css" />
					<link rel="stylesheet" href="/css/app.css" />
					<script src="/js/auth.js" defer />
					{props.scripts?.map((src) => (
						<script src={src} defer />
					))}
				</head>
				<body>
					<a class="skip" href="#main">
						Skip to content
					</a>
					<header class="site-header on-brand">
						<div class="wrap header-row">
							<Wordmark href={visitor === "flow" ? undefined : SITE_URL} />
							<Nav visitor={visitor} />
						</div>
					</header>
					<main id="main">
						{props.rows ? (
							<>
								<div class="page-head on-brand">
									<div class="wrap">{head}</div>
								</div>
								<div class="rows wrap">{props.children}</div>
							</>
						) : (
							<>
								<div class="page-head task on-brand">
									<div class="wrap">
										{head}
										{props.children && (
											<div class="sheet on-paper" data-sheet>
												{props.children}
											</div>
										)}
									</div>
								</div>
								{props.below && <div class="rows wrap">{props.below}</div>}
							</>
						)}
					</main>
					<footer class="site-footer on-brand">
						<div class="wrap footer-row">
							<Wordmark />
							<p>
								Indebtio keeps records. It doesn't collect debts, handle money or give legal advice.
							</p>
							<p class="footer-links">
								<a href={`${SITE_URL}/privacy/`}>Privacy</a>
								<a href={`${SITE_URL}/terms/`}>Terms</a>
								<a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a>
							</p>
						</div>
					</footer>
				</body>
			</html>
		</>
	);
}

/** One subject on a page of rows: its heading and explanation beside its controls. */
export function Row(props: { id: string; title: Child; about?: Child; children?: Child }) {
	return (
		<section class="row" aria-labelledby={props.id}>
			<div class="row-head">
				<h2 id={props.id}>{props.title}</h2>
				{props.about && <p>{props.about}</p>}
			</div>
			<div class="row-body">{props.children}</div>
		</section>
	);
}

/** A label and a value, for facts that aren't money. Money uses the ledger line. */
function Fact(props: { name: Child; value: Child; note?: Child }) {
	return (
		<div>
			<dt>{props.name}</dt>
			<dd>
				{props.value}
				{props.note && <span class="fact-note"> {props.note}</span>}
			</dd>
		</div>
	);
}

function ErrorSlot(props: { message?: string }) {
	return (
		<>
			{props.message && (
				<p class="notice error" role="alert">
					{props.message}
				</p>
			)}
			<p class="notice error" role="alert" data-error hidden />
			<p class="notice" role="status" data-info hidden />
		</>
	);
}

export function HomePage() {
	return (
		<Layout
			title="Indebtio"
			heading="Indebtio lives in your AI assistant"
			lede="Add this address to Claude, ChatGPT or another assistant. The first time it connects, you sign in here."
			below={
				<>
					<Row id="claude-title" title="In Claude">
						<p>
							Open Settings → Connectors and choose <em>Add custom connector</em>. Paste the address
							and click Connect. A window opens where you sign in and choose what Claude may do.
						</p>
					</Row>
					<Row id="chatgpt-title" title="In ChatGPT">
						<p>
							Turn on developer mode under Settings → Apps &amp; Connectors → Advanced, then create
							a connector with the address. A window opens where you sign in.
						</p>
					</Row>
					<Row id="other-title" title="In another assistant">
						<p>
							<a href={`${SITE_URL}/#connect`}>See the steps</a> for Claude Code, Cursor and other
							apps.
						</p>
					</Row>
				</>
			}
		>
			<div class="field">
				<label for="address">Indebtio's address</label>
				<input
					id="address"
					class="input mono"
					type="text"
					value={new URL("/mcp", env.PUBLIC_URL).toString()}
					readonly
				/>
			</div>
			<section class="section" aria-labelledby="account-title">
				<h2 id="account-title">Already use Indebtio?</h2>
				<p class="hint">Manage your sign-in, connected assistants and data.</p>
				<a class="button secondary wide" href="/account">
					Your account
				</a>
			</section>
		</Layout>
	);
}

function ClientContext(props: { client: ConnectingClient }) {
	return (
		<div class="context">
			<p>
				<strong>{props.client.name}</strong> wants to connect to Indebtio.
			</p>
			<p class="quiet">
				{props.client.domain
					? `From ${props.client.domain}. `
					: "This name comes from the app itself and isn't checked. "}
				After you sign in, you choose what it may do. To cancel, close this window.
			</p>
		</div>
	);
}

function AcceptTerms() {
	return (
		<p class="hint">
			By creating an account you accept the <a href={`${SITE_URL}/terms/`}>terms</a>. The{" "}
			<a href={`${SITE_URL}/privacy/`}>privacy policy</a> explains what's stored.
		</p>
	);
}

export function LoginPage(props: {
	next: string;
	google: boolean;
	/** Already signed in, and asked to prove it again before a sensitive change. */
	confirm?: boolean;
	error?: string;
	client?: ConnectingClient;
}) {
	return (
		<Layout
			title="Sign in"
			visitor="flow"
			heading={
				props.confirm
					? "Confirm it's you"
					: props.client
						? "Sign in to continue"
						: "Sign in to Indebtio"
			}
			lede={
				props.confirm
					? "It's been a while since you signed in. Sign in again to continue: this protects your account if someone else gets hold of a device."
					: props.google
						? "No password needed. Use the passkey on your phone, computer or password manager, or your Google account."
						: "No password and no email. Use the passkey on your phone, computer or password manager."
			}
		>
			{props.client && <ClientContext client={props.client} />}
			<ErrorSlot message={props.error} />
			<div class="stack">
				<button type="button" class="primary wide" data-passkey-login data-next={props.next}>
					Sign in with a passkey
				</button>
				{props.google && (
					<a
						class="button secondary wide"
						href={`/auth/google/start?next=${encodeURIComponent(props.next)}`}
					>
						Continue with Google
					</a>
				)}
			</div>
			{!props.confirm && (
				<details class="section">
					<summary>New here? Create an account</summary>
					<form class="stack" data-passkey-register data-next={props.next}>
						{props.google && (
							<p class="hint">You can also use Continue with Google above, without a passkey.</p>
						)}
						<p class="hint">
							A passkey is a sign-in your device keeps for you, unlocked with your fingerprint, face
							or screen lock. Indebtio never sees it.
						</p>
						<div class="field">
							<label for="name">Your first name</label>
							<input
								id="name"
								class="input"
								name="displayName"
								type="text"
								required
								maxlength={60}
								autocomplete="given-name"
							/>
							<p class="hint">Shown to people you share a debt with. Nothing else is needed.</p>
						</div>
						<button type="submit" class="secondary wide">
							Create an account with a passkey
						</button>
						<AcceptTerms />
					</form>
				</details>
			)}
			<details class="section">
				<summary>Lost your passkey? Use a recovery code</summary>
				<form class="stack" method="post" action="/auth/recovery">
					<input type="hidden" name="next" value={props.next} />
					<div class="field">
						<label for="code">Recovery code</label>
						<input
							id="code"
							class="input mono"
							type="text"
							name="code"
							required
							placeholder="XXXX-XXXX-XXXX"
							autocomplete="one-time-code"
							autocapitalize="characters"
							spellcheck={false}
						/>
					</div>
					<button type="submit" class="secondary wide">
						Sign in with recovery code
					</button>
				</form>
			</details>
		</Layout>
	);
}

/** After signing in with a Google account Indebtio doesn't know: new here, or already have an account? */
export function GoogleSignUpPage(props: { name: string; next: string }) {
	return (
		<Layout
			title="Create an account"
			visitor="flow"
			heading="New to Indebtio?"
			lede="No account uses this Google account yet."
		>
			<form class="stack" method="post" action="/auth/google/create">
				<div class="field">
					<label for="name">Your first name</label>
					<input
						id="name"
						class="input"
						name="displayName"
						type="text"
						required
						maxlength={60}
						autocomplete="given-name"
						value={props.name}
					/>
					<p class="hint">
						Shown to people you share a debt with. Indebtio doesn't see your email address.
					</p>
				</div>
				<button type="submit" class="primary wide">
					Create an account
				</button>
				<AcceptTerms />
			</form>
			<section class="section" aria-labelledby="existing-title">
				<h2 id="existing-title">Already have an account?</h2>
				<p>
					Sign in with your passkey or a recovery code. You can then connect Google on your account
					page.
				</p>
				<a class="button secondary wide" href={`/login?next=${encodeURIComponent(props.next)}`}>
					Sign in to my account
				</a>
			</section>
		</Layout>
	);
}

/** Recovery codes with copy and download. auth.js builds the same markup after sign-up. */
export function RecoveryCodes(props: { codes: string[]; next: string; heading: string }) {
	return (
		<Layout
			title="Recovery codes"
			visitor="flow"
			heading={props.heading}
			lede="Save these recovery codes somewhere safe, like a password manager. Each one signs you in once if you lose your passkey. They won't be shown again."
		>
			<ol class="codes" data-codes>
				{props.codes.map((code) => (
					<li>{code}</li>
				))}
			</ol>
			<div class="actions split">
				<button type="button" class="secondary" data-codes-copy>
					Copy codes
				</button>
				<button type="button" class="secondary" data-codes-download>
					Download as text
				</button>
			</div>
			<p class="hint" role="status" data-codes-status />
			<a class="button primary wide" href={props.next}>
				I've saved them, continue
			</a>
		</Layout>
	);
}

export interface Assistant {
	grantId: string;
	name: string;
	canWrite: boolean;
	connectedAt: Date;
}

const connectedOn = new Intl.DateTimeFormat("en-GB", {
	day: "numeric",
	month: "long",
	year: "numeric",
	timeZone: "UTC",
});

export function AccountPage(props: {
	user: User;
	passkeys: PasskeyInfo[];
	recoveryCodesLeft: number;
	google: boolean;
	canConnectGoogle: boolean;
	notice?: string;
	error?: string;
	/** The VAPID public key, for turning on notifications. */
	pushKey: string;
	notificationDevices: number;
	assistants: Assistant[];
	apiKeys: ApiKey[];
}) {
	const pay = payDetails(props.user);
	const noCodes = props.recoveryCodesLeft === 0;
	const low = !noCodes && props.recoveryCodesLeft <= 2;
	const onlyGoogle = props.google && props.passkeys.length === 0 && noCodes;
	return (
		<Layout
			title="Your account"
			visitor="account"
			rows
			scripts={["/js/push.js"]}
			heading={`Hi ${props.user.display_name}`}
			lede="Everything else happens in your AI assistant. This page is for your sign-in, connections and data."
		>
			{props.notice && (
				<p class="notice" role="status">
					{props.notice}
				</p>
			)}
			<ErrorSlot message={props.error} />
			<Row id="signin-title" title="Sign-in methods">
				<dl class="facts">
					<Fact name="Passkeys" value={props.passkeys.length} />
					{props.google && <Fact name="Google" value="connected" />}
					<Fact
						name="Unused recovery codes"
						value={props.recoveryCodesLeft}
						note={low ? "(running low, make new ones)" : undefined}
					/>
				</dl>
				{onlyGoogle && (
					<p class="notice">
						Google is your only way to sign in. Add a passkey or make recovery codes as a backup, in
						case you lose your Google account.
					</p>
				)}
				{props.passkeys.map((passkey) => {
					const name = passkey.label ?? "Passkey";
					const added = connectedOn.format(new Date(passkey.created_at));
					return (
						<form class="item" method="post" action="/account/passkeys/remove">
							<input type="hidden" name="id" value={passkey.id} />
							<p>
								<strong>{name}</strong>
								<br />
								<span class="hint">
									Added {added} ·{" "}
									{passkey.last_used_at
										? `last used ${connectedOn.format(new Date(passkey.last_used_at))}`
										: "not used yet"}
								</span>
							</p>
							<button type="submit" class="secondary" aria-label={`Remove ${name}, added ${added}`}>
								Remove
							</button>
						</form>
					);
				})}
				<div class="actions">
					<button type="button" class="secondary" data-passkey-add>
						Add a passkey on this device
					</button>
					{props.canConnectGoogle && (
						<form method="post" action="/auth/google/connect">
							<button type="submit" class="secondary">
								Connect Google
							</button>
						</form>
					)}
					{props.google && !onlyGoogle && (
						<form method="post" action="/account/google/remove">
							<button type="submit" class="secondary">
								Disconnect Google
							</button>
						</form>
					)}
				</div>
				<details>
					<summary>{noCodes ? "Make recovery codes" : "Make new recovery codes"}</summary>
					<form class="stack" method="post" action="/account/recovery-codes">
						<p class="hint">
							{noCodes
								? "Each code signs you in once if you can't sign in any other way. You'll see them once, so save them somewhere safe."
								: "New codes cancel all your old ones, including any you've saved. You'll see the new ones once."}
						</p>
						<button type="submit" class="secondary">
							{noCodes ? "Make recovery codes" : "Cancel old codes and make new ones"}
						</button>
					</form>
				</details>
			</Row>
			<Row
				id="devices-title"
				title="Lost a device?"
				about="Remove its passkey above, which also signs you out on all other devices. Or just sign out everywhere else. Assistants and API keys stay connected; remove those below."
			>
				<form method="post" action="/account/sign-out-others">
					<button type="submit" class="secondary">
						Sign out everywhere else
					</button>
				</form>
			</Row>
			<Row id="assistants-title" title="Connected assistants">
				{props.assistants.length === 0 ? (
					<p>
						None yet. <a href={`${SITE_URL}/#connect`}>How to add Indebtio to one</a>
					</p>
				) : (
					props.assistants.map((a) => (
						<form class="item" method="post" action="/account/assistants/remove">
							<input type="hidden" name="grantId" value={a.grantId} />
							<p>
								<strong>{a.name}</strong>
								<br />
								<span class="hint">
									{a.canWrite ? "Can read and change your debts" : "Can read your debts"} ·
									connected {connectedOn.format(a.connectedAt)}
								</span>
							</p>
							<button type="submit" class="secondary" aria-label={`Disconnect ${a.name}`}>
								Disconnect
							</button>
						</form>
					))
				)}
			</Row>
			<Row
				id="push-title"
				title="Notifications"
				about="Get a notification when a reminder is due, with your message ready to send, and when someone answers on a debt page."
			>
				<div class="stack" data-push data-key={props.pushKey}>
					<dl class="facts">
						<Fact name="Devices with notifications" value={props.notificationDevices} />
					</dl>
					<p class="notice" role="status" data-push-status hidden />
					<p class="notice" data-push-ios hidden>
						On iPhone, notifications work once {HOST} is on your Home Screen: tap Share, then Add to
						Home Screen, then open Indebtio from there and come back to this page.
					</p>
					<button type="button" class="secondary" data-push-on>
						Turn on notifications on this device
					</button>
					<button type="button" class="secondary" data-push-off hidden>
						Turn off notifications on this device
					</button>
				</div>
			</Row>
			<Row
				id="pay-title"
				title="How people pay you"
				about="Your debt pages can show your bank account or a payment link, once the other person has entered their code. Indebtio never handles the money."
			>
				{pay ? (
					<dl class="facts">
						{pay.iban && <Fact name="Bank account" value={`…${pay.iban.slice(-4)}`} />}
						{pay.link && <Fact name="Payment link" value={new URL(pay.link).hostname} />}
						{pay.note && <Fact name="Other" value={pay.note} />}
					</dl>
				) : (
					<p>Not set, so your debt pages don't say how to pay.</p>
				)}
				<div class="actions">
					<a class="button secondary" href="/account/pay">
						{pay ? "Change" : "Add how to pay you"}
					</a>
				</div>
			</Row>
			<Row
				id="calendar-title"
				title="Calendar"
				about="See due dates and reminders in your own calendar app. It gets a private address to subscribe to."
			>
				{props.user.calendar_hash && (
					<form class="item" method="post" action="/account/calendar/remove">
						<p>
							<strong>Calendar address</strong>
							<br />
							<span class="hint">On. Calendar apps look for changes every few hours.</span>
						</p>
						<button type="submit" class="secondary">
							Turn off
						</button>
					</form>
				)}
				<form method="post" action="/account/calendar">
					<button type="submit" class="secondary">
						{props.user.calendar_hash ? "Make a new address" : "Make a calendar address"}
					</button>
				</form>
			</Row>
			<Row
				id="keys-title"
				title="API keys"
				about={
					<>
						For your own scripts. If you only use an assistant, you don't need one.{" "}
						<a href={`${SITE_URL}/docs/`}>Developer docs</a>
					</>
				}
			>
				{props.apiKeys.map((key) => (
					<form class="item" method="post" action="/account/keys/remove">
						<input type="hidden" name="id" value={key.id} />
						<p>
							<strong>{key.name}</strong>
							<br />
							<span class="hint">
								{key.can_write ? "Can read and change your debts" : "Can read your debts"} ·{" "}
								{key.last_used_at
									? `last used ${connectedOn.format(new Date(key.last_used_at))}`
									: "never used"}
							</span>
						</p>
						<button type="submit" class="secondary" aria-label={`Delete ${key.name}`}>
							Delete
						</button>
					</form>
				))}
				<details>
					<summary>Make an API key</summary>
					<form class="stack" method="post" action="/account/keys">
						<div class="field">
							<label for="key-name">What it's for</label>
							<input id="key-name" name="name" class="input" maxlength={60} required />
						</div>
						<label class="check">
							<input type="checkbox" name="write" value="yes" />
							<span>It may also create, change and delete debts</span>
						</label>
						<button type="submit" class="secondary">
							Make the key
						</button>
					</form>
				</details>
			</Row>
			<Row
				id="data-title"
				title="Your data"
				about={`Closed debts are deleted after ${props.user.retention_months} months. Ask your assistant to change that to 3, 12 or 36 months. You can download a copy of everything at any time.`}
			>
				<div class="actions">
					<a class="button secondary" href="/account/export.json" download>
						All data (JSON)
					</a>
					<a class="button secondary" href="/account/export.csv" download>
						Sheet (CSV)
					</a>
				</div>
				<details>
					<summary>Delete your account</summary>
					<form class="stack" method="post" action="/account/delete">
						<p class="hint">
							This deletes your account and every debt in it at once, and the debt pages you shared
							stop working. It can't be undone, so download a copy first if you want one.
						</p>
						<label class="check">
							<input type="checkbox" name="confirm" value="yes" required />
							<span>Delete my account and all my debts</span>
						</label>
						<button type="submit" class="secondary">
							Delete my account
						</button>
					</form>
				</details>
			</Row>
		</Layout>
	);
}

export function ConsentPage(props: { details: ConsentDescription; handle: string; user: User }) {
	const { details } = props;
	// Every request to Indebtio needs "read", so it isn't offered as a choice.
	const optional = details.scope.filter((scope) => scope !== "read");
	return (
		<Layout
			title="Allow access"
			visitor="flow"
			heading={`Allow ${details.clientName} to use your Indebtio account?`}
			lede={`Signed in as ${props.user.display_name}.`}
		>
			<dl class="facts">
				<Fact
					name="Published by"
					value={details.clientDomain ?? "not verified"}
					note={details.clientDomain ? undefined : "(its name can't be checked)"}
				/>
				<Fact name="Access goes to" value={details.redirectHost} />
			</dl>
			{details.redirectIsLoopback && (
				<div class="notice warn" role="note">
					<p>
						<strong>This sends access to an app on your computer.</strong>
					</p>
					<p>Continue only if you just started connecting from it.</p>
				</div>
			)}
			<form method="post" action="/authorize">
				<input type="hidden" name="handle" value={props.handle} />
				<fieldset class="scopes">
					<legend>It will be able to</legend>
					{details.scope.includes("read") && (
						<div class="check fixed">
							<span class="coin full" aria-hidden="true" />
							<span>{scopeLabel("read")}</span>
							<input type="hidden" name="scope" value="read" />
						</div>
					)}
					{optional.map((scope) => (
						<label class="check">
							<input type="checkbox" name="scope" value={scope} checked />
							<span>{scopeLabel(scope)}</span>
						</label>
					))}
				</fieldset>
				<div class="actions split">
					<button type="submit" name="decision" value="deny" class="secondary">
						Deny
					</button>
					<button type="submit" name="decision" value="approve" class="primary">
						Allow
					</button>
				</div>
			</form>
		</Layout>
	);
}

function scopeLabel(scope: string): string {
	switch (scope) {
		case "read":
			return "See your debts, reminders and account (always needed)";
		case "write":
			return "Create and change debts, payments and reminders";
		case "offline_access":
			return "Stay connected without signing in again";
		default:
			return scope;
	}
}

export function ApiKeyPage(props: { apiKey: string }) {
	return (
		<Layout title="Your API key" heading="Your API key" lede="Copy it now. It isn't shown again.">
			<p class="address mono">{props.apiKey}</p>
			<p>Anyone who has it can use your account, so keep it out of chats and shared code.</p>
			<a class="button primary" href="/account">
				Done
			</a>
		</Layout>
	);
}

export function CalendarPage(props: { address: string }) {
	return (
		<Layout
			title="Your calendar address"
			heading="Your calendar address"
			lede="Copy it now. It isn't shown again, but you can always make a new one."
		>
			<p class="address mono">{props.address}</p>
			<p>
				In your calendar app, add a calendar by address (Google Calendar: Other calendars, From URL.
				Apple Calendar: File, New Calendar Subscription).
			</p>
			<p>
				Anyone who has the address can see the names, amounts and dates in it, so keep it to
				yourself.
			</p>
			<a class="button primary" href="/account">
				Done
			</a>
		</Layout>
	);
}

export function PayPage(props: {
	values: Record<"name" | "iban" | "link" | "note", string | null>;
	error?: string;
}) {
	const { values } = props;
	return (
		<Layout
			title="How people pay you"
			heading="How people pay you"
			lede="Your debt pages show this once the other person has entered their code. Fill in what you use and leave the rest empty."
		>
			<ErrorSlot message={props.error} />
			<form method="post" action="/account/pay" class="stack">
				<div class="field">
					<label for="pay-iban">Bank account (IBAN)</label>
					<input
						id="pay-iban"
						name="iban"
						class="input mono"
						maxlength={42}
						autocomplete="off"
						spellcheck={false}
						value={values.iban ?? undefined}
					/>
				</div>
				<div class="field">
					<label for="pay-name">Name on the bank account</label>
					<input
						id="pay-name"
						name="name"
						class="input"
						maxlength={70}
						autocomplete="name"
						aria-describedby="pay-name-hint"
						value={values.name ?? undefined}
					/>
					<p class="hint" id="pay-name-hint">
						For debts in euro, the page also shows a QR code that many European banking apps can
						scan.
					</p>
				</div>
				<div class="field">
					<label for="pay-link">Payment link</label>
					<input
						id="pay-link"
						name="link"
						class="input"
						maxlength={300}
						inputmode="url"
						autocomplete="off"
						aria-describedby="pay-link-hint"
						value={values.link ?? undefined}
					/>
					<p class="hint" id="pay-link-hint">
						For example from PayPal, Revolut, Wise, MobilePay, Vipps, Venmo or Tikkie.
					</p>
				</div>
				<div class="field">
					<label for="pay-note">Anything else</label>
					<input
						id="pay-note"
						name="note"
						class="input"
						maxlength={200}
						autocomplete="off"
						aria-describedby="pay-note-hint"
						value={values.note ?? undefined}
					/>
					<p class="hint" id="pay-note-hint">
						For example a MobilePay or Swish number, or an account without an IBAN.
					</p>
				</div>
				<button type="submit" class="primary wide">
					Save
				</button>
			</form>
		</Layout>
	);
}

export function AccountDeletedPage() {
	return (
		<Layout
			title="Account deleted"
			visitor="flow"
			heading="Your account is deleted"
			lede="Your debts and the pages you shared are gone too."
		>
			<p>
				You can remove Indebtio from your assistant's settings. Your browser or password manager may
				still list the passkey; you can delete it there.
			</p>
		</Layout>
	);
}

export function ErrorPage(props: { message: string }) {
	return (
		<Layout
			title="Something went wrong"
			visitor="flow"
			heading="Something went wrong"
			lede={props.message}
		>
			<p>
				Close this window, go back to your assistant and start connecting again. If it keeps
				happening, the <a href={`${SITE_URL}/#connect`}>setup steps</a> may help.
			</p>
		</Layout>
	);
}

/** The page a reminder notification opens: the message, ready to copy or share. */
export function NudgePage(props: {
	nudgeId: string;
	direction: "owed_to_me" | "owed_by_me";
	name: string;
	balance: string;
	text: string;
	linkMissing: boolean;
	sentAt: string | null;
}) {
	const { name, text } = props;
	const toMe = props.direction === "owed_to_me";
	const encoded = encodeURIComponent(text);
	return (
		<Layout
			title={toMe ? `Nudge ${name}` : `You owe ${name}`}
			scripts={["/js/share.js"]}
			heading={toMe ? `Time to nudge ${name}` : `Reminder: you owe ${name}`}
			lede={
				toMe
					? `About ${props.balance}. Send this from your own chat app; Indebtio doesn't send anything for you.`
					: `${props.balance} is left to pay. Here's the note you asked for.`
			}
		>
			{props.sentAt && (
				<p class="notice done" role="status">
					Marked as sent.
				</p>
			)}
			{props.linkMissing && (
				<p class="notice warn">
					The debt page link can't be filled in for this one. Ask your assistant for a new link and
					code for {name}, and add them to the message.
				</p>
			)}
			<div class="field">
				<label for="message">{toMe ? `Your message to ${name}` : "Your note"}</label>
				<textarea id="message" class="input" rows={6} readonly data-message>
					{text}
				</textarea>
			</div>
			<p class="notice" role="status" data-share-status hidden />
			{toMe && (
				<div class="share-actions">
					<button type="button" class="primary" data-copy>
						Copy message
					</button>
					<button type="button" class="secondary" data-share hidden>
						Share…
					</button>
					<a class="button secondary" href={`https://wa.me/?text=${encoded}`} rel="noopener">
						WhatsApp
					</a>
					<a class="button secondary" href={`sms:?&body=${encoded}`}>
						Text message
					</a>
				</div>
			)}
			{!props.sentAt && (
				<form method="post" action={`/n/${props.nudgeId}/sent`} class="section">
					<button type="submit" class={toMe ? "secondary wide" : "primary wide"}>
						{toMe ? "I've sent it" : "Done"}
					</button>
					<p class="hint">
						{toMe
							? "Mark it sent once you've sent it, so your assistant doesn't remind you again."
							: "Your assistant stops showing this once it's marked done."}
					</p>
				</form>
			)}
		</Layout>
	);
}
