/** @jsxImportSource hono/jsx */
import type { ConsentDescription } from "@cloudflare/workers-oauth-provider";
import type { Child } from "hono/jsx";
import type { User } from "../db/users.ts";

// Hono's JSX escapes every interpolated value, which matters on the consent
// page: client names and scopes come from whoever registered the client.

const styles = `
:root { color-scheme: light dark; --accent: #2f6f5e; --muted: #6b7280; --line: #d1d5db; }
* { box-sizing: border-box; }
body { margin: 0; font: 16px/1.5 system-ui, sans-serif; display: grid; min-height: 100vh; place-items: center; padding: 24px; }
main { width: 100%; max-width: 420px; }
h1 { font-size: 1.5rem; margin: 0 0 8px; }
p { margin: 0 0 16px; }
.muted { color: var(--muted); font-size: 0.9rem; }
.card { border: 1px solid var(--line); border-radius: 12px; padding: 20px; margin: 16px 0; }
label { display: block; font-weight: 600; margin-bottom: 4px; }
input[type=text] { width: 100%; padding: 10px; border: 1px solid var(--line); border-radius: 8px; font: inherit; margin-bottom: 12px; }
button, .button { display: block; width: 100%; padding: 10px 14px; border-radius: 8px; border: 1px solid var(--accent); background: var(--accent); color: white; font: inherit; font-weight: 600; text-align: center; text-decoration: none; cursor: pointer; }
button.secondary, .button.secondary { background: transparent; color: inherit; border-color: var(--line); }
.row { display: flex; gap: 8px; }
.row > * { flex: 1; }
.error { color: #b91c1c; }
.warning { border-left: 4px solid #d97706; padding-left: 12px; }
ol.codes { font-family: ui-monospace, monospace; font-size: 1.05rem; columns: 2; }
details { margin-top: 16px; }
`;

function Layout(props: { title: string; children: Child }) {
	return (
		<html lang="en">
			<head>
				<meta charset="utf-8" />
				<meta name="viewport" content="width=device-width, initial-scale=1" />
				<meta name="robots" content="noindex" />
				<meta name="referrer" content="no-referrer" />
				<title>{`${props.title} · Indebtio`}</title>
				<style dangerouslySetInnerHTML={{ __html: styles }} />
				<script src="/js/auth.js" defer />
			</head>
			<body>
				<main>{props.children}</main>
			</body>
		</html>
	);
}

export function HomePage() {
	return (
		<Layout title="Indebtio">
			<h1>Indebtio</h1>
			<p>Keep track of money people owe you, and nudge them kindly, from your own AI assistant.</p>
			<p class="muted">
				Add <code>https://indebt.io/mcp</code> as a connector in Claude, ChatGPT, Cursor or any MCP
				client. You sign in the first time it connects.
			</p>
			<a class="button secondary" href="/account">
				Your account
			</a>
		</Layout>
	);
}

export function LoginPage(props: { next: string; google: boolean; error?: string }) {
	return (
		<Layout title="Sign in">
			<h1>Sign in to Indebtio</h1>
			<p class="muted">
				No passwords. Use a passkey (Face ID, Touch ID, Windows Hello or a password manager).
			</p>
			{props.error && <p class="error">{props.error}</p>}
			<p class="error" data-error hidden />
			<div class="card">
				<button type="button" data-passkey-login data-next={props.next}>
					Sign in with a passkey
				</button>
				{props.google && (
					<p style="margin: 12px 0 0">
						<a
							class="button secondary"
							href={`/auth/google/start?next=${encodeURIComponent(props.next)}`}
						>
							Continue with Google
						</a>
					</p>
				)}
			</div>
			<div class="card">
				<form data-passkey-register data-next={props.next}>
					<label for="name">New here? Your first name</label>
					<input
						id="name"
						name="displayName"
						type="text"
						required
						maxlength={60}
						autocomplete="given-name"
					/>
					<button type="submit" class="secondary">
						Create an account with a passkey
					</button>
				</form>
			</div>
			<details>
				<summary>Lost your passkey? Use a recovery code</summary>
				<form method="post" action="/auth/recovery">
					<input type="hidden" name="next" value={props.next} />
					<input
						type="text"
						name="code"
						required
						placeholder="XXXX-XXXX-XXXX"
						autocomplete="one-time-code"
					/>
					<button type="submit" class="secondary">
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
			<p>
				Save these recovery codes somewhere safe, like a password manager. Each one signs you in
				once if you lose your passkey. They won't be shown again.
			</p>
			<ol class="codes">
				{props.codes.map((code) => (
					<li>{code}</li>
				))}
			</ol>
			<a class="button" href={props.next}>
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
			{props.notice && <p class="warning">{props.notice}</p>}
			<p class="muted">
				Everything else happens in your AI assistant. This page only manages how you sign in.
			</p>
			<p class="error" data-error hidden />
			<div class="card">
				<p>
					<strong>{props.passkeys}</strong> passkey{props.passkeys === 1 ? "" : "s"}
					{props.google ? " · Google connected" : ""}
				</p>
				<button type="button" data-passkey-add>
					Add a passkey on this device
				</button>
			</div>
			<div class="card">
				<p>
					<strong>{props.recoveryCodesLeft}</strong> unused recovery code
					{props.recoveryCodesLeft === 1 ? "" : "s"}
				</p>
				<form method="post" action="/account/recovery-codes">
					<button type="submit" class="secondary">
						Make new recovery codes
					</button>
				</form>
			</div>
			<form method="post" action="/auth/logout">
				<button type="submit" class="secondary">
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
			<p class="muted">Signed in as {props.user.display_name}.</p>
			<p>
				{details.clientDomain ? (
					<>
						Published by <strong>{details.clientDomain}</strong>.
					</>
				) : (
					"This app registered itself, so its name is not verified."
				)}{" "}
				Access will be sent to <strong>{details.redirectHost}</strong>.
			</p>
			{details.redirectIsLoopback && (
				<p class="warning">
					<strong>This sends access to an app on your computer.</strong> Continue only if you just
					started connecting from it.
				</p>
			)}
			<form method="post" action="/authorize">
				<input type="hidden" name="handle" value={props.handle} />
				<div class="card">
					{details.scope.map((scope) => (
						<label style="font-weight: 400">
							<input type="checkbox" name="scope" value={scope} checked /> {scopeLabel(scope)}
						</label>
					))}
				</div>
				<div class="row">
					<button type="submit" name="decision" value="deny" class="secondary">
						Deny
					</button>
					<button type="submit" name="decision" value="approve">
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
			<p>{props.message}</p>
			<p class="muted">Go back to your assistant and try connecting again.</p>
		</Layout>
	);
}
