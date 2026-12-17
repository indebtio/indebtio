/** @jsxImportSource hono/jsx */
import type { ConsentDescription } from "@cloudflare/workers-oauth-provider";
import type { Child } from "hono/jsx";
import type { User } from "../db/users.ts";

// Hono's JSX escapes every interpolated value, which matters on the consent
// page: client names and scopes come from whoever registered the client.

function Layout(props: { title: string; children: Child }) {
	return (
		<html lang="en">
			<head>
				<meta charset="utf-8" />
				<meta name="viewport" content="width=device-width, initial-scale=1" />
				<meta name="robots" content="noindex" />
				<meta name="referrer" content="same-origin" />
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
			</head>
			<body>
				<header class="app-header">
					<a class="wordmark" href="https://indebtio.com" aria-label="Indebtio">
						indebtio
					</a>
				</header>
				<main class="page">{props.children}</main>
				<footer class="app-footer">
					<p>Indebtio keeps records. It doesn't collect debts or give legal advice.</p>
				</footer>
			</body>
		</html>
	);
}

/** A name, a dotted leader and a value: the brand's ledger line. */
function Ledger(props: { name: Child; value: Child; tone?: "owed" | "settled" | "low" }) {
	return (
		<p class={props.tone ? `ledger ${props.tone}` : "ledger"}>
			<span class="ledger-name">{props.name}</span>
			<span class="ledger-amount">{props.value}</span>
		</p>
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
		</>
	);
}

export function HomePage() {
	return (
		<Layout title="Indebtio">
			<h1>Indebtio runs inside your AI assistant</h1>
			<p class="lede">
				Add this address as a connector in Claude, ChatGPT, Cursor or any MCP app. You sign in the
				first time it connects.
			</p>
			<p class="address mono">https://indebt.io/mcp</p>
			<div class="actions">
				<a class="button" href="https://indebtio.com/#connect">
					How to connect
				</a>
				<a class="button secondary" href="/account">
					Your account
				</a>
			</div>
		</Layout>
	);
}

export function LoginPage(props: { next: string; google: boolean; error?: string }) {
	return (
		<Layout title="Sign in">
			<h1>Sign in to Indebtio</h1>
			<p class="lede">No passwords. Use the passkey on your phone, computer or password manager.</p>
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
			<section class="section" aria-labelledby="new-title">
				<h2 id="new-title">New here?</h2>
				<form class="stack" data-passkey-register data-next={props.next}>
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
					<button type="submit" class="wide">
						Create an account with a passkey
					</button>
				</form>
			</section>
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

export function RecoveryCodes(props: { codes: string[]; next: string; heading: string }) {
	return (
		<Layout title="Recovery codes">
			<h1>{props.heading}</h1>
			<p class="lede">
				Save these recovery codes somewhere safe, like a password manager. Each one signs you in
				once if you lose your passkey. They won't be shown again.
			</p>
			<ol class="codes">
				{props.codes.map((code) => (
					<li>{code}</li>
				))}
			</ol>
			<a class="button primary wide" href={props.next}>
				I've saved them, continue
			</a>
		</Layout>
	);
}

export function AccountPage(props: {
	user: User;
	passkeys: number;
	recoveryCodesLeft: number;
	google: boolean;
	notice?: string;
}) {
	return (
		<Layout title="Your account">
			<h1>Hi {props.user.display_name}</h1>
			<p class="lede">
				Everything else happens in your AI assistant. This page only manages how you sign in.
			</p>
			{props.notice && (
				<p class="notice" role="status">
					{props.notice}
				</p>
			)}
			<ErrorSlot />
			<section class="section" aria-labelledby="signin-title">
				<h2 id="signin-title">Sign-in methods</h2>
				<div class="ledger-list">
					<Ledger name="Passkeys" value={props.passkeys} />
					{props.google && <Ledger name="Google" value="connected" />}
					<Ledger
						name="Unused recovery codes"
						value={props.recoveryCodesLeft}
						tone={props.recoveryCodesLeft <= 2 ? "low" : undefined}
					/>
				</div>
				<div class="stack">
					<button type="button" class="wide" data-passkey-add>
						Add a passkey on this device
					</button>
					<form method="post" action="/account/recovery-codes">
						<button type="submit" class="secondary wide">
							Make new recovery codes
						</button>
					</form>
				</div>
				<p class="hint">Making new codes cancels the old ones.</p>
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
	return (
		<Layout title="Allow access">
			<h1>Allow {details.clientName} to use your Indebtio account?</h1>
			<p class="lede">Signed in as {props.user.display_name}.</p>
			<div class="ledger-list">
				<Ledger
					name="Published by"
					value={details.clientDomain ?? "not verified"}
					tone={details.clientDomain ? undefined : "low"}
				/>
				<Ledger name="Access goes to" value={details.redirectHost} />
			</div>
			{!details.clientDomain && (
				<p class="hint">This app registered itself, so its name can't be checked.</p>
			)}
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
					{details.scope.map((scope) => (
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
			return "See your debts, reminders and account";
		case "write":
			return "Create and change debts, payments and reminders";
		case "offline_access":
			return "Stay connected without signing in again";
		default:
			return scope;
	}
}

export function ErrorPage(props: { message: string }) {
	return (
		<Layout title="Something went wrong">
			<h1>Something went wrong</h1>
			<p class="lede">{props.message}</p>
			<p>Go back to your assistant and try connecting again.</p>
		</Layout>
	);
}
