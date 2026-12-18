/** @jsxImportSource hono/jsx */
import type { ApiKey } from "../db/api-keys.ts";
import type { ConsentDescription } from "@cloudflare/workers-oauth-provider";
import { raw } from "hono/html";
import type { Child } from "hono/jsx";
import type { User } from "../db/users.ts";

// Hono's JSX escapes every interpolated value, which matters on the consent
// page: client names and scopes come from whoever registered the client.

/** The app that sent the user here, when they arrive from an assistant's sign-in. */
export type ConnectingClient = { name: string; domain?: string };

/** The coin mark (packages/brand/mark.svg) and the name. */
export function Wordmark(props: { href?: string }) {
	const mark = (
		<svg class="wordmark-mark" viewBox="0 0 64 64" aria-hidden="true">
			<path d="M30 8A20 20 0 0 0 30 48Z" />
			<path d="M34 16A20 20 0 0 1 34 56Z" />
		</svg>
	);
	return props.href ? (
		<a class="wordmark" href={props.href} aria-label="Indebtio">
			{mark}
			<span aria-hidden="true">indebtio</span>
		</a>
	) : (
		<span class="wordmark">
			{mark}
			indebtio
		</span>
	);
}

/**
 * The page frame. During a sign-in or consent flow the wordmark is not a link, so nobody
 * leaves the flow by accident; elsewhere it goes to indebtio.com.
 */
export function Layout(props: {
	title: string;
	inFlow?: boolean;
	/** Extra scripts from /js, loaded deferred. */
	scripts?: string[];
	children: Child;
}) {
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
					<header class="app-header on-brand">
						<Wordmark href={props.inFlow ? undefined : "https://indebtio.com"} />
					</header>
					<main class="page">{props.children}</main>
					<footer class="app-footer">
						<p>
							Indebtio keeps records. It doesn't collect debts, handle money or give legal advice.
						</p>
						<p>
							<a href="https://indebtio.com/privacy">Privacy</a> ·{" "}
							<a href="https://indebtio.com/terms">Terms</a>
						</p>
					</footer>
				</body>
			</html>
		</>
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
		<Layout title="Indebtio">
			<h1>Indebtio lives in your AI assistant</h1>
			<p class="lede">
				Add this address to Claude, ChatGPT or another assistant. The first time it connects, you
				sign in here.
			</p>
			<p class="address mono">https://indebt.io/mcp</p>
			<div class="actions">
				<a class="button primary" href="https://indebtio.com/#connect">
					How to add it
				</a>
				<a class="button secondary" href="/account">
					Your account
				</a>
			</div>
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
			By creating an account you accept the <a href="https://indebtio.com/terms">terms</a>. The{" "}
			<a href="https://indebtio.com/privacy">privacy policy</a> explains what's stored.
		</p>
	);
}

export function LoginPage(props: {
	next: string;
	google: boolean;
	error?: string;
	client?: ConnectingClient;
}) {
	return (
		<Layout title="Sign in" inFlow>
			{props.client && <ClientContext client={props.client} />}
			<h1>{props.client ? "Sign in to continue" : "Sign in to Indebtio"}</h1>
			<p class="lede">
				{props.google
					? "No password needed. Use the passkey on your phone, computer or password manager, or your Google account."
					: "No password and no email. Use the passkey on your phone, computer or password manager."}
			</p>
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
		<Layout title="Create an account" inFlow>
			<h1>New to Indebtio?</h1>
			<p class="lede">No account uses this Google account yet.</p>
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
		<Layout title="Recovery codes">
			<h1>{props.heading}</h1>
			<p class="lede">
				Save these recovery codes somewhere safe, like a password manager. Each one signs you in
				once if you lose your passkey. They won't be shown again.
			</p>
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
	passkeys: number;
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
	const noCodes = props.recoveryCodesLeft === 0;
	const low = !noCodes && props.recoveryCodesLeft <= 2;
	const onlyGoogle = props.google && props.passkeys === 0 && noCodes;
	return (
		<Layout title="Your account" scripts={["/js/push.js"]}>
			<h1>Hi {props.user.display_name}</h1>
			<p class="lede">
				Everything else happens in your AI assistant. This page is for your sign-in, connections and
				data.
			</p>
			{props.notice && (
				<p class="notice" role="status">
					{props.notice}
				</p>
			)}
			<ErrorSlot message={props.error} />
			<section class="section" aria-labelledby="signin-title">
				<h2 id="signin-title">Sign-in methods</h2>
				<dl class="facts">
					<Fact name="Passkeys" value={props.passkeys} />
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
				<button type="button" class="wide" data-passkey-add>
					Add a passkey on this device
				</button>
				{props.canConnectGoogle && (
					<form method="post" action="/auth/google/connect">
						<button type="submit" class="secondary wide">
							Connect Google
						</button>
					</form>
				)}
				{props.google && !onlyGoogle && (
					<form method="post" action="/account/google/remove">
						<button type="submit" class="secondary wide">
							Disconnect Google
						</button>
					</form>
				)}
				<details>
					<summary>{noCodes ? "Make recovery codes" : "Make new recovery codes"}</summary>
					<form class="stack" method="post" action="/account/recovery-codes">
						<p class="hint">
							{noCodes
								? "Each code signs you in once if you can't sign in any other way. You'll see them once, so save them somewhere safe."
								: "New codes cancel all your old ones, including any you've saved. You'll see the new ones once."}
						</p>
						<button type="submit" class="secondary wide">
							{noCodes ? "Make recovery codes" : "Cancel old codes and make new ones"}
						</button>
					</form>
				</details>
			</section>
			<section class="section" aria-labelledby="assistants-title">
				<h2 id="assistants-title">Connected assistants</h2>
				{props.assistants.length === 0 ? (
					<p>
						None yet. <a href="https://indebtio.com/#connect">How to add Indebtio to one</a>
					</p>
				) : (
					props.assistants.map((a) => (
						<form class="stack" method="post" action="/account/assistants/remove">
							<input type="hidden" name="grantId" value={a.grantId} />
							<p>
								<strong>{a.name}</strong>
								<br />
								<span class="hint">
									{a.canWrite ? "Can read and change your debts" : "Can read your debts"} ·
									connected {connectedOn.format(a.connectedAt)}
								</span>
							</p>
							<button type="submit" class="secondary wide" aria-label={`Disconnect ${a.name}`}>
								Disconnect
							</button>
						</form>
					))
				)}
			</section>
			<section class="section" aria-labelledby="push-title" data-push data-key={props.pushKey}>
				<h2 id="push-title">Notifications</h2>
				<p>
					Get a notification when a reminder is due, with your message ready to send, and when
					someone answers on a debt page.
				</p>
				<dl class="facts">
					<Fact name="Devices with notifications" value={props.notificationDevices} />
				</dl>
				<p class="notice" role="status" data-push-status hidden />
				<p class="notice" data-push-ios hidden>
					On iPhone, notifications work once indebt.io is on your Home Screen: tap Share, then Add
					to Home Screen, then open Indebtio from there and come back to this page.
				</p>
				<button type="button" class="wide" data-push-on>
					Turn on notifications on this device
				</button>
				<button type="button" class="secondary wide" data-push-off hidden>
					Turn off notifications on this device
				</button>
			</section>
			<section class="section" aria-labelledby="keys-title">
				<h2 id="keys-title">API keys</h2>
				<p>
					For your own scripts. If you only use an assistant, you don't need one.{" "}
					<a href="/api/v1/openapi.json">API description</a>
				</p>
				{props.apiKeys.map((key) => (
					<form class="stack" method="post" action="/account/keys/remove">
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
						<button type="submit" class="secondary wide" aria-label={`Delete ${key.name}`}>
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
						<button type="submit" class="secondary wide">
							Make the key
						</button>
					</form>
				</details>
			</section>
			<section class="section" aria-labelledby="data-title">
				<h2 id="data-title">Your data</h2>
				<p>
					Closed debts are deleted after {props.user.retention_months} months. Ask your assistant to
					change that to 3, 12 or 36 months. You can download a copy of everything at any time.
				</p>
				<div class="actions split">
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
						<button type="submit" class="secondary wide">
							Delete my account
						</button>
					</form>
				</details>
			</section>
			<form class="section" method="post" action="/auth/logout">
				<button type="submit" class="secondary wide">
					Sign out
				</button>
			</form>
		</Layout>
	);
}

export function ConsentPage(props: { details: ConsentDescription; handle: string; user: User }) {
	const { details } = props;
	// Every request to Indebtio needs "read", so it isn't offered as a choice.
	const optional = details.scope.filter((scope) => scope !== "read");
	return (
		<Layout title="Allow access" inFlow>
			<h1>Allow {details.clientName} to use your Indebtio account?</h1>
			<p class="lede">Signed in as {props.user.display_name}.</p>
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
		<Layout title="Your API key">
			<h1>Your API key</h1>
			<p class="lede">Copy it now. It isn't shown again.</p>
			<p>
				<code style="overflow-wrap: anywhere">{props.apiKey}</code>
			</p>
			<p>Anyone who has it can use your account, so keep it out of chats and shared code.</p>
			<a class="button" href="/account">
				Done
			</a>
		</Layout>
	);
}

export function AccountDeletedPage() {
	return (
		<Layout title="Account deleted">
			<h1>Your account is deleted</h1>
			<p class="lede">Your debts and the pages you shared are gone too.</p>
			<p>
				You can remove Indebtio from your assistant's settings. Your browser or password manager may
				still list the passkey; you can delete it there.
			</p>
		</Layout>
	);
}

export function ErrorPage(props: { message: string }) {
	return (
		<Layout title="Something went wrong" inFlow>
			<h1>Something went wrong</h1>
			<p class="lede">{props.message}</p>
			<p>
				Close this window, go back to your assistant and start connecting again. If it keeps
				happening, the <a href="https://indebtio.com/#connect">setup steps</a> may help.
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
		<Layout title={toMe ? `Nudge ${name}` : `You owe ${name}`} scripts={["/js/share.js"]}>
			<h1>{toMe ? `Time to nudge ${name}` : `Reminder: you owe ${name}`}</h1>
			<p class="lede">
				{toMe
					? `About ${props.balance}. Send this from your own chat app; Indebtio doesn't send anything for you.`
					: `${props.balance} is left to pay. Here's the note you asked for.`}
			</p>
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
