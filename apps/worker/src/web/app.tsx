/** @jsxImportSource hono/jsx */
import {
	AuthorizationError,
	CimdFetchError,
	type OAuthHelpers,
} from "@cloudflare/workers-oauth-provider";
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from "@simplewebauthn/server";
import { Hono, type Context } from "hono";
import { countAction } from "../counts.ts";
import { logSecurity } from "../auth/log.ts";
import { googleAuthorizeUrl, googleEnabled, googleIdentity } from "../auth/google.ts";
import {
	authenticationOptions,
	registrationOptions,
	verifyAuthentication,
	verifyRegistration,
} from "../auth/passkeys.ts";
import {
	currentUser,
	endOtherSessions,
	endSession,
	safeNext,
	setFlow,
	signedInRecently,
	startSession,
	takeFlow,
} from "../auth/session.ts";
import { randomId } from "../crypto.ts";
import {
	addGoogle,
	addPasskey,
	countUnusedRecoveryCodes,
	createUser,
	findGoogleUser,
	findPasskey,
	forgetConsents,
	listPasskeyIds,
	listPasskeys,
	regenerateRecoveryCodes,
	removeGoogle,
	removePasskey,
	touchPasskey,
	useRecoveryCode,
	type User,
} from "../db/users.ts";
import {
	AccountDeletedPage,
	AccountPage,
	CalendarPage,
	PayPage,
	ApiKeyPage,
	ConsentPage,
	type Assistant,
	type ConnectingClient,
	ErrorPage,
	GoogleSignUpPage,
	HomePage,
	LoginPage,
	NudgePage,
	RecoveryCodes,
} from "./pages.tsx";
import { balanceMinor } from "../core/debts.ts";
import { DomainError } from "../core/errors.ts";
import { mayGetAccess, maySignUp, network } from "../core/limits.ts";
import { exportCsv, exportJson } from "../core/export.ts";
import { calendarFeed, calendarUser, makeCalendar, removeCalendar } from "../core/calendar.ts";
import { parsePayDetails, payDetails, savePayDetails } from "../core/pay.ts";
import { spaced } from "./pay.tsx";
import { formatMoney } from "../core/money.ts";
import {
	countSubscriptions,
	removeSubscription,
	saveSubscription,
	vapidPublicKey,
} from "../core/push.ts";
import { getNudge, markNudgeSent } from "../core/reminders.ts";
import { deleteAccount } from "../core/retention.ts";
import { api } from "../api/app.ts";
import { createApiKey, deleteApiKey, listApiKeys } from "../db/api-keys.ts";
import { admin } from "./admin.tsx";
import { debtor } from "./debtor.tsx";

type AppEnv = { Bindings: Env & { OAUTH_PROVIDER: OAuthHelpers } };
type Ctx = Context<AppEnv>;

export const app = new Hono<AppEnv>();

// Security headers for every page this app renders. The consent page also gets
// the anti-framing headers from beginConsent().
app.use(async (c, next) => {
	await next();
	c.header("X-Content-Type-Options", "nosniff");
	// Never leak URLs to other sites; same-origin requests keep a normal Origin header.
	c.header("Referrer-Policy", "same-origin");
	c.header("X-Frame-Options", "DENY");
	c.header(
		"Content-Security-Policy",
		"default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; base-uri 'none'; object-src 'none'; frame-ancestors 'none'",
	);
	// Pages show debts, recovery codes and account details: never keep a copy.
	if (!c.res.headers.has("Cache-Control")) c.header("Cache-Control", "private, no-store");
});

// Before the cross-site check: the API takes a key and ignores cookies.
app.route("/api/v1", api);

// State-changing requests must come from our own pages (CSRF protection).
// Browsers send Sec-Fetch-Site on every request; it is the reliable signal.
// Origin is only a fallback for clients without it, because a form posted
// from a page with a strict referrer policy sends "Origin: null".
app.use(async (c, next) => {
	if (c.req.method !== "GET" && c.req.method !== "HEAD") {
		const site = c.req.header("Sec-Fetch-Site");
		const origin = c.req.header("Origin");
		const sameOrigin = site
			? site === "same-origin" || site === "none"
			: !origin || origin === new URL(c.env.PUBLIC_URL).origin;
		if (!sameOrigin) return c.text("Cross-site request refused", 403);
	}
	await next();
});

const clientIp = (c: Ctx) => c.req.header("CF-Connecting-IP") ?? "local";

const TOO_MANY_SIGN_UPS = "No more new accounts can be made from here today. Try again tomorrow.";

// Brute-force protection on every sign-in endpoint, keyed by client IP.
app.use("/auth/*", async (c, next) => {
	const { success } = await c.env.AUTH_RATE_LIMIT.limit({ key: network(clientIp(c)) });
	if (!success) return c.text("Too many attempts. Wait a minute and try again.", 429);
	await next();
});

/** A text field from a submitted form, or "" if it is missing or a file. */
function field(form: FormData, name: string): string {
	const value = form.get(name);
	return typeof value === "string" ? value : "";
}

/** Where to sign in again before a sensitive change, or null if that just happened. */
async function confirmFirst(c: Ctx, next = "/account?done=confirmed"): Promise<string | null> {
	if (await signedInRecently(c)) return null;
	return `/login?confirm=1&next=${encodeURIComponent(next)}`;
}

app.get("/", (c) => c.html(<HomePage />));
app.get("/health", (c) => c.json({ ok: true }));
app.route("/d", debtor);
app.route("/admin", admin);

// ---------------------------------------------------------------------------
// Sign-in pages
// ---------------------------------------------------------------------------

/** The link carries only which message to show, so nobody can put their own words on this page. */
const LOGIN_ERRORS = {
	recovery: "That recovery code isn't valid or was already used.",
	google: "Google sign-in didn't complete. Try again.",
	expired: "This sign-up expired. Try again.",
	name: "Enter your first name. Try again.",
};
type LoginError = keyof typeof LOGIN_ERRORS;

app.get("/login", async (c) => {
	const next = safeNext(c.req.query("next"));
	return c.html(
		<LoginPage
			next={next}
			google={googleEnabled(c.env)}
			confirm={c.req.query("confirm") === "1" && Boolean(await currentUser(c))}
			error={LOGIN_ERRORS[c.req.query("error") as LoginError]}
			client={await connectingClient(c, next)}
		/>,
	);
});

/** When sign-in is part of an assistant connecting, name that assistant on the page. */
async function connectingClient(c: Ctx, next: string): Promise<ConnectingClient | undefined> {
	if (!next.startsWith("/authorize?")) return undefined;
	try {
		const oauth = c.env.OAUTH_PROVIDER;
		const authRequest = await oauth.parseAuthRequest(new Request(new URL(next, c.req.url)));
		const details = await oauth.describeConsent(authRequest);
		return { name: details.clientName, domain: details.clientDomain };
	} catch {
		// A broken or expired request still gets the plain sign-in page; /authorize reports it.
		return undefined;
	}
}

app.get("/account", async (c) => {
	const user = await currentUser(c);
	if (!user) return c.redirect("/login?next=/account");
	const [passkeys, codesLeft, google, devices, assistants, apiKeys] = await Promise.all([
		listPasskeys(c.env.DB, user.id),
		countUnusedRecoveryCodes(c.env.DB, user.id),
		c.env.DB.prepare("SELECT 1 FROM credentials WHERE type = 'google' AND user_id = ?")
			.bind(user.id)
			.first(),
		countSubscriptions(c.env.DB, user.id),
		connectedAssistants(c.env.OAUTH_PROVIDER, user.id),
		listApiKeys(c.env.DB, user.id),
	]);
	const notice =
		{
			confirmed: "Thanks, it's you. For the next 10 minutes you can make the change.",
			removed: "Passkey removed, and you're signed out on all other devices.",
			"signed-out": "You're signed out everywhere except here.",
			pay: "Saved. Your debt pages show this once the other person has entered their code.",
			calendar: "The calendar address has stopped working.",
		}[c.req.query("done") ?? ""] ??
		(c.req.query("recovered") === "1"
			? "You signed in with a recovery code. Add a passkey on this device so you don't run out."
			: c.req.query("google") === "connected"
				? "Google is connected. You can now sign in with it."
				: c.req.query("google") === "removed"
					? "Google is disconnected. You can't sign in with it any more."
					: c.req.query("assistant") === "removed"
						? "Disconnected. That assistant can't see or change anything any more."
						: undefined);
	const error = {
		failed: "Connecting Google didn't complete. Try again.",
		taken: "That Google account already belongs to another Indebtio account.",
		needed: "Google is your only way to sign in. Add a passkey or make recovery codes first.",
		passkey: "That's your only way to sign in. Add another passkey or make recovery codes first.",
	}[c.req.query("error") ?? c.req.query("google") ?? ""];
	return c.html(
		<AccountPage
			user={user}
			passkeys={passkeys}
			recoveryCodesLeft={codesLeft}
			google={Boolean(google)}
			canConnectGoogle={!google && googleEnabled(c.env)}
			notice={notice}
			error={error}
			pushKey={vapidPublicKey(c.env.VAPID_PRIVATE_JWK)}
			notificationDevices={devices}
			assistants={assistants}
			apiKeys={apiKeys}
		/>,
	);
});

// Push subscriptions for this browser (public/js/push.js).
app.post("/account/push", async (c) => {
	const user = await currentUser(c);
	if (!user) return c.json({ error: "Not signed in" }, 401);
	const body = await c.req.json<{ endpoint?: string; keys?: { p256dh?: string; auth?: string } }>();
	try {
		await saveSubscription(c.env.DB, user.id, {
			endpoint: String(body.endpoint ?? ""),
			keys: { p256dh: String(body.keys?.p256dh ?? ""), auth: String(body.keys?.auth ?? "") },
		});
	} catch {
		return c.json({ error: "Invalid subscription" }, 400);
	}
	return c.json({ ok: true });
});

app.post("/account/push/remove", async (c) => {
	const user = await currentUser(c);
	if (!user) return c.json({ error: "Not signed in" }, 401);
	const body = await c.req.json<{ endpoint?: string }>();
	await removeSubscription(c.env.DB, user.id, String(body.endpoint ?? ""));
	return c.json({ ok: true });
});

// The page a reminder notification opens: the message to send, and "I've sent it".
const links = (c: Ctx) => ({ baseUrl: c.env.PUBLIC_URL, key: c.env.LINK_KEY });

app.get("/n/:id", async (c) => {
	const user = await currentUser(c);
	const id = c.req.param("id");
	if (!user) return c.redirect(`/login?next=${encodeURIComponent(`/n/${id}`)}`);
	try {
		const { nudge, debt, text, linkMissing } = await getNudge(c.env.DB, links(c), user.id, id);
		return c.html(
			<NudgePage
				nudgeId={nudge.id}
				direction={debt.direction}
				name={debt.counterparty_name}
				balance={formatMoney(balanceMinor(debt), debt.currency)}
				text={text}
				linkMissing={linkMissing}
				sentAt={nudge.sent_at}
			/>,
		);
	} catch (error) {
		if (error instanceof DomainError) return c.html(<ErrorPage message={error.message} />, 404);
		throw error;
	}
});

app.post("/n/:id/sent", async (c) => {
	const user = await currentUser(c);
	const id = c.req.param("id");
	if (!user) return c.redirect(`/login?next=${encodeURIComponent(`/n/${id}`)}`);
	try {
		await markNudgeSent(c.env.DB, user.id, { nudgeId: id });
	} catch (error) {
		if (error instanceof DomainError) return c.html(<ErrorPage message={error.message} />, 404);
		throw error;
	}
	return c.redirect(`/n/${id}`, 303);
});

app.post("/account/recovery-codes", async (c) => {
	const user = await currentUser(c);
	if (!user) return c.redirect("/login?next=/account");
	const confirm = await confirmFirst(c);
	if (confirm) return c.redirect(confirm, 303);
	const codes = await regenerateRecoveryCodes(c.env.DB, user.id);
	logSecurity("recovery_codes_made", { userId: user.id });
	return c.html(<RecoveryCodes codes={codes} next="/account" heading="Your new recovery codes" />);
});

app.post("/account/passkeys/remove", async (c) => {
	const user = await currentUser(c);
	if (!user) return c.redirect("/login?next=/account", 303);
	const confirm = await confirmFirst(c);
	if (confirm) return c.redirect(confirm, 303);
	const id = field(await c.req.formData(), "id");
	if (!(await removePasskey(c.env.DB, user.id, id))) {
		return c.redirect("/account?error=passkey", 303);
	}
	// Whoever has the device may still be signed in on it.
	await endOtherSessions(c, user.id);
	logSecurity("passkey_removed", { userId: user.id });
	return c.redirect("/account?done=removed", 303);
});

app.post("/account/sign-out-others", async (c) => {
	const user = await currentUser(c);
	if (!user) return c.redirect("/login?next=/account", 303);
	await endOtherSessions(c, user.id);
	logSecurity("signed_out_everywhere", { userId: user.id });
	return c.redirect("/account?done=signed-out", 303);
});

app.get("/account/:file{export\\.(json|csv)}", async (c) => {
	const user = await currentUser(c);
	if (!user) return c.redirect("/login?next=/account");
	const confirm = await confirmFirst(c);
	if (confirm) return c.redirect(confirm);
	const csv = c.req.param("file").endsWith("csv");
	const body = csv
		? await exportCsv(c.env.DB, user)
		: JSON.stringify(await exportJson(c.env.DB, user), null, 2);
	return c.body(body, 200, {
		"Content-Type": csv ? "text/csv; charset=utf-8" : "application/json; charset=utf-8",
		"Content-Disposition": `attachment; filename="indebtio.${csv ? "csv" : "json"}"`,
		"Cache-Control": "private, no-store",
	});
});

// Only here and not as an MCP tool: the other person's messages reach the
// assistant, and no text from them should ever be able to delete an account.
app.post("/account/delete", async (c) => {
	const user = await currentUser(c);
	if (!user) return c.redirect("/login?next=/account", 303);
	const confirm = await confirmFirst(c);
	if (confirm) return c.redirect(confirm, 303);
	if (field(await c.req.formData(), "confirm") !== "yes") return c.redirect("/account", 303);
	await deleteAccount(c.env.DB, user.id);
	await endSession(c);
	logSecurity("account_deleted", { userId: user.id });
	// The tokens already stopped working with the account; this clears them away.
	c.executionCtx.waitUntil(revokeAllGrants(c.env.OAUTH_PROVIDER, user.id));
	return c.html(<AccountDeletedPage />);
});

async function allGrants(oauth: OAuthHelpers, userId: string) {
	const grants = [];
	let cursor: string | undefined;
	do {
		const page = await oauth.listUserGrants(userId, { limit: 100, cursor });
		grants.push(...page.items);
		cursor = page.cursor;
	} while (cursor);
	return grants;
}

/** The assistants a user connected, newest first. One may appear twice, from two devices. */
async function connectedAssistants(oauth: OAuthHelpers, userId: string): Promise<Assistant[]> {
	const items = await allGrants(oauth, userId);
	const names = new Map<string, Promise<string>>();
	const nameOf = async (clientId: string) => {
		try {
			return (await oauth.lookupClient(clientId))?.clientName || "Unnamed assistant";
		} catch {
			return "Unnamed assistant"; // its metadata page is gone
		}
	};
	for (const { clientId } of items) {
		if (!names.has(clientId)) names.set(clientId, nameOf(clientId));
	}
	const assistants = await Promise.all(
		items.map(async (grant) => ({
			grantId: grant.id,
			name: await names.get(grant.clientId)!,
			canWrite: grant.scope.includes("write"),
			connectedAt: new Date(grant.createdAt * 1000),
		})),
	);
	return assistants.sort((a, b) => b.connectedAt.getTime() - a.connectedAt.getTime());
}

app.post("/account/assistants/remove", async (c) => {
	const user = await currentUser(c);
	if (!user) return c.redirect("/login?next=/account", 303);
	const grantId = field(await c.req.formData(), "grantId");
	if (!grantId || grantId.includes(":")) return c.redirect("/account", 303);
	// Only this user's grants are found under their id.
	await c.env.OAUTH_PROVIDER.revokeGrant(grantId, user.id);
	await forgetConsents(c.env.DB, user.id);
	logSecurity("assistant_removed", { userId: user.id });
	return c.redirect("/account?assistant=removed", 303);
});

// Only here and not as an MCP tool, so a key never ends up in a chat.
app.post("/account/keys", async (c) => {
	const user = await currentUser(c);
	if (!user) return c.redirect("/login?next=/account", 303);
	const confirm = await confirmFirst(c);
	if (confirm) return c.redirect(confirm, 303);
	const form = await c.req.formData();
	try {
		const key = await createApiKey(c.env.DB, user.id, {
			name: field(form, "name"),
			canWrite: field(form, "write") === "yes",
		});
		logSecurity("api_key_made", { userId: user.id });
		return c.html(<ApiKeyPage apiKey={key} />);
	} catch (error) {
		if (error instanceof DomainError) return c.html(<ErrorPage message={error.message} />, 400);
		throw error;
	}
});

app.post("/account/keys/remove", async (c) => {
	const user = await currentUser(c);
	if (!user) return c.redirect("/login?next=/account", 303);
	await deleteApiKey(c.env.DB, user.id, field(await c.req.formData(), "id"));
	logSecurity("api_key_removed", { userId: user.id });
	return c.redirect("/account", 303);
});

// How to pay the user, shown on their debt pages. Only here and not as an MCP tool:
// see src/core/pay.ts. The form is behind the fresh sign-in, so nothing typed is lost.
app.get("/account/pay", async (c) => {
	const user = await currentUser(c);
	if (!user) return c.redirect("/login?next=/account/pay");
	const confirm = await confirmFirst(c, "/account/pay");
	if (confirm) return c.redirect(confirm);
	const { name = null, iban = null, link = null, note = null } = payDetails(user) ?? {};
	return c.html(<PayPage values={{ name, iban: iban && spaced(iban), link, note }} />);
});

app.post("/account/pay", async (c) => {
	const user = await currentUser(c);
	if (!user) return c.redirect("/login?next=/account/pay", 303);
	const confirm = await confirmFirst(c, "/account/pay");
	if (confirm) return c.redirect(confirm, 303);
	const form = await c.req.formData();
	const [name, iban, link, note] = ["name", "iban", "link", "note"].map((key) => field(form, key));
	const values = { name: name!, iban: iban!, link: link!, note: note! };
	try {
		await savePayDetails(c.env.DB, user.id, parsePayDetails(values));
	} catch (error) {
		if (!(error instanceof DomainError)) throw error;
		return c.html(<PayPage values={values} error={error.message} />, 400);
	}
	logSecurity("pay_details_changed", { userId: user.id });
	return c.redirect("/account?done=pay", 303);
});

// Only here too: whoever has the address can read what's in the calendar.
app.post("/account/calendar", async (c) => {
	const user = await currentUser(c);
	if (!user) return c.redirect("/login?next=/account", 303);
	const confirm = await confirmFirst(c);
	if (confirm) return c.redirect(confirm, 303);
	const address = await makeCalendar(c.env.DB, user.id, c.env.PUBLIC_URL);
	logSecurity("calendar_made", { userId: user.id });
	return c.html(<CalendarPage address={address} />);
});

app.post("/account/calendar/remove", async (c) => {
	const user = await currentUser(c);
	if (!user) return c.redirect("/login?next=/account", 303);
	await removeCalendar(c.env.DB, user.id);
	logSecurity("calendar_removed", { userId: user.id });
	return c.redirect("/account?done=calendar", 303);
});

app.get("/c/:file{[A-Za-z0-9_-]{16,64}\\.ics}", async (c) => {
	const token = c.req.param("file").slice(0, -4);
	const user = await calendarUser(c.env.DB, token);
	if (!user) return c.text("This calendar doesn't exist any more.", 404);
	const { success } = await c.env.AUTH_RATE_LIMIT.limit({ key: `calendar:${user.id}` });
	if (!success) return c.text("Too many requests. Wait a minute and try again.", 429);
	return c.body(await calendarFeed(c.env.DB, user), 200, {
		"Content-Type": "text/calendar; charset=utf-8",
		"X-Robots-Tag": "noindex, nofollow",
	});
});

app.post("/account/google/remove", async (c) => {
	const user = await currentUser(c);
	if (!user) return c.redirect("/login?next=/account", 303);
	const confirm = await confirmFirst(c);
	if (confirm) return c.redirect(confirm, 303);
	const removed = await removeGoogle(c.env.DB, user.id);
	if (removed) {
		await endOtherSessions(c, user.id);
		logSecurity("google_removed", { userId: user.id });
	}
	return c.redirect(`/account?google=${removed ? "removed" : "needed"}`, 303);
});

async function revokeAllGrants(oauth: OAuthHelpers, userId: string): Promise<void> {
	for (const grant of await allGrants(oauth, userId)) await oauth.revokeGrant(grant.id, userId);
}

app.post("/auth/logout", async (c) => {
	await endSession(c);
	return c.redirect("/login");
});

// ---------------------------------------------------------------------------
// Passkeys (JSON endpoints driven by /js/auth.js)
// ---------------------------------------------------------------------------

type RegisterFlow = { challenge: string; userId: string; displayName: string; next: string };
type LoginFlow = { challenge: string; next: string };
type AddFlow = { challenge: string; userId: string };

app.post("/auth/passkey/register/options", async (c) => {
	const body = await c.req.json<{ displayName?: string; next?: string }>();
	const displayName = body.displayName?.trim().slice(0, 60);
	if (!displayName) return c.json({ error: "Enter your first name." }, 400);
	// Before the browser makes a passkey that would belong to no account.
	if (!(await maySignUp(c.env, clientIp(c), { count: false }))) {
		return c.json({ error: TOO_MANY_SIGN_UPS }, 429);
	}
	const userId = randomId();
	const options = await registrationOptions(c.env, { webauthnId: userId, name: displayName });
	await setFlow<RegisterFlow>(c, "register", {
		challenge: options.challenge,
		userId,
		displayName,
		next: safeNext(body.next),
	});
	return c.json(options);
});

app.post("/auth/passkey/register/verify", async (c) => {
	const flow = await takeFlow<RegisterFlow>(c, "register");
	if (!flow) return c.json({ error: "This sign-up expired. Try again." }, 400);
	const verified = await verifyRegistration(
		c.env,
		await c.req.json<RegistrationResponseJSON>(),
		flow.challenge,
	);
	if (!verified) return c.json({ error: "The passkey could not be verified." }, 400);
	if (!(await maySignUp(c.env, clientIp(c)))) return c.json({ error: TOO_MANY_SIGN_UPS }, 429);
	const user = await createUser(c.env.DB, flow.displayName, flow.userId);
	await addPasskey(c.env.DB, user.id, verified.credential, verified.label);
	const codes = await regenerateRecoveryCodes(c.env.DB, user.id);
	await startSession(c, user.id);
	countAction("signup");
	logSecurity("account_created", { userId: user.id, method: "passkey" });
	return c.json({ codes, next: flow.next });
});

app.post("/auth/passkey/login/options", async (c) => {
	const body = await c.req.json<{ next?: string }>();
	const options = await authenticationOptions(c.env);
	await setFlow<LoginFlow>(c, "login", { challenge: options.challenge, next: safeNext(body.next) });
	return c.json(options);
});

app.post("/auth/passkey/login/verify", async (c) => {
	const flow = await takeFlow<LoginFlow>(c, "login");
	if (!flow) return c.json({ error: "This sign-in expired. Try again." }, 400);
	const response = await c.req.json<AuthenticationResponseJSON>();
	const stored = await findPasskey(c.env.DB, response.id);
	if (!stored) return c.json({ error: "This passkey isn't registered with Indebtio." }, 400);
	const counter = await verifyAuthentication(c.env, response, flow.challenge, stored);
	if (counter === null) {
		logSecurity("sign_in_failed", { userId: stored.user_id, method: "passkey" });
		return c.json({ error: "The passkey could not be verified." }, 400);
	}
	await touchPasskey(c.env.DB, stored.id, counter);
	await startSession(c, stored.user_id);
	logSecurity("signed_in", { userId: stored.user_id, method: "passkey" });
	return c.json({ next: flow.next });
});

app.post("/auth/passkey/add/options", async (c) => {
	const user = await currentUser(c);
	if (!user) return c.json({ error: "Sign in first." }, 401);
	const confirm = await confirmFirst(c);
	if (confirm) return c.json({ error: "Confirm it's you first.", confirm }, 403);
	const existing = await listPasskeyIds(c.env.DB, user.id);
	const options = await registrationOptions(
		c.env,
		{ webauthnId: user.id, name: user.display_name },
		existing,
	);
	await setFlow<AddFlow>(c, "add", { challenge: options.challenge, userId: user.id });
	return c.json(options);
});

app.post("/auth/passkey/add/verify", async (c) => {
	const flow = await takeFlow<AddFlow>(c, "add");
	const userId = (await currentUser(c))?.id;
	if (!flow || flow.userId !== userId)
		return c.json({ error: "This request expired. Try again." }, 400);
	const verified = await verifyRegistration(
		c.env,
		await c.req.json<RegistrationResponseJSON>(),
		flow.challenge,
	);
	if (!verified) return c.json({ error: "The passkey could not be verified." }, 400);
	await addPasskey(c.env.DB, userId, verified.credential, verified.label);
	logSecurity("passkey_added", { userId });
	return c.json({ next: "/account" });
});

// ---------------------------------------------------------------------------
// Recovery codes
// ---------------------------------------------------------------------------

app.post("/auth/recovery", async (c) => {
	const form = await c.req.formData();
	const next = safeNext(field(form, "next"));
	const userId = await useRecoveryCode(c.env.DB, field(form, "code"));
	if (!userId) {
		logSecurity("sign_in_failed", { method: "recovery_code" });
		return loginError(c, "recovery", next);
	}
	await startSession(c, userId);
	logSecurity("signed_in", { userId, method: "recovery_code" });
	// Back to what they were doing, such as connecting an assistant.
	return c.redirect(next === "/account" ? "/account?recovered=1" : next);
});

// ---------------------------------------------------------------------------
// Google
// ---------------------------------------------------------------------------

type GoogleFlow = {
	state: string;
	verifier: string;
	next: string;
	/** Set when a signed-in user is connecting Google to their account. */
	connectTo?: string;
};
/** A Google account nobody has used here yet, until the person says they're new. */
type GoogleSignUpFlow = { sub: string; next: string };

function loginError(c: Ctx, error: LoginError, next = "/account") {
	return c.redirect(`/login?next=${encodeURIComponent(next)}&error=${error}`, 303);
}

app.get("/auth/google/start", async (c) => {
	if (!googleEnabled(c.env)) return c.notFound();
	const { url, state, verifier } = await googleAuthorizeUrl(c.env);
	await setFlow<GoogleFlow>(c, "google", { state, verifier, next: safeNext(c.req.query("next")) });
	return c.redirect(url);
});

// From the account page: adds Google to the account that's signed in.
app.post("/auth/google/connect", async (c) => {
	if (!googleEnabled(c.env)) return c.notFound();
	const user = await currentUser(c);
	if (!user) return c.redirect("/login?next=/account", 303);
	const confirm = await confirmFirst(c);
	if (confirm) return c.redirect(confirm, 303);
	const { url, state, verifier } = await googleAuthorizeUrl(c.env);
	const flow = { state, verifier, next: "/account", connectTo: user.id };
	await setFlow<GoogleFlow>(c, "google", flow);
	return c.redirect(url, 303);
});

app.get("/auth/google/callback", async (c) => {
	if (!googleEnabled(c.env)) return c.notFound();
	const flow = await takeFlow<GoogleFlow>(c, "google");
	const failed = () =>
		flow?.connectTo ? c.redirect("/account?google=failed") : loginError(c, "google", flow?.next);
	const code = c.req.query("code");
	if (!flow || !code || c.req.query("state") !== flow.state) return failed();
	let identity;
	try {
		identity = await googleIdentity(c.env, code, flow.verifier);
	} catch (error) {
		console.error("google sign-in failed", error);
		return failed();
	}
	const existing = await findGoogleUser(c.env.DB, identity.sub);
	if (flow.connectTo) {
		// Only for whoever started it: they may have signed out or switched accounts since.
		if ((await currentUser(c))?.id !== flow.connectTo) return failed();
		if (existing && existing !== flow.connectTo) return c.redirect("/account?google=taken");
		if (!existing) {
			await addGoogle(c.env.DB, flow.connectTo, identity.sub);
			logSecurity("google_connected", { userId: flow.connectTo });
		}
		return c.redirect("/account?google=connected");
	}
	if (existing) {
		await startSession(c, existing);
		logSecurity("signed_in", { userId: existing, method: "google" });
		return c.redirect(flow.next);
	}
	// Ask before making an account: someone who signed up with a passkey would
	// otherwise end up in a second, empty one.
	await setFlow<GoogleSignUpFlow>(c, "google-sign-up", { sub: identity.sub, next: flow.next });
	return c.html(<GoogleSignUpPage name={identity.name} next={flow.next} />);
});

app.post("/auth/google/create", async (c) => {
	const flow = await takeFlow<GoogleSignUpFlow>(c, "google-sign-up");
	if (!flow) return loginError(c, "expired");
	const name = field(await c.req.formData(), "displayName")
		.trim()
		.slice(0, 60);
	if (!name) return loginError(c, "name", flow.next);
	// A second click on the button signs in to the account the first one made.
	const existing = await findGoogleUser(c.env.DB, flow.sub);
	if (existing) {
		await startSession(c, existing);
		logSecurity("signed_in", { userId: existing, method: "google" });
		return c.redirect(flow.next, 303);
	}
	if (!(await maySignUp(c.env, clientIp(c)))) {
		return c.html(<ErrorPage message={TOO_MANY_SIGN_UPS} />, 429);
	}
	const user = await createUser(c.env.DB, name);
	await addGoogle(c.env.DB, user.id, flow.sub);
	await startSession(c, user.id);
	countAction("signup");
	logSecurity("account_created", { userId: user.id, method: "google" });
	// No recovery codes here: Google has its own account recovery, and this is often
	// halfway through connecting an assistant. The account page suggests a backup.
	return c.redirect(flow.next, 303);
});

// ---------------------------------------------------------------------------
// OAuth authorization for MCP clients: sign in, then per-client consent.
// ---------------------------------------------------------------------------

function authorizeError(c: Ctx, error: unknown) {
	if (error instanceof AuthorizationError && error.redirectTo) return c.redirect(error.redirectTo);
	if (error instanceof AuthorizationError || error instanceof CimdFetchError) {
		const message =
			error instanceof AuthorizationError
				? error.description
				: "The app asking for access could not be verified.";
		return c.html(<ErrorPage message={message ?? "The request was not valid."} />, 400);
	}
	throw error;
}

function tooManyConnections(c: Ctx, userId: string) {
	logSecurity("access_limited", { userId });
	return c.html(
		<ErrorPage message="Your assistants connected too many times today. Try again tomorrow." />,
		429,
	);
}

/** What a remembered approval is tied to: this user, until they disconnect an assistant. */
const rememberFor = (c: Ctx, user: User) => ({
	secret: c.env.CONSENT_SECRET,
	subject: user.consent_version ? `${user.id}.${user.consent_version}` : user.id,
});

app.get("/authorize", async (c) => {
	try {
		const oauth = c.env.OAUTH_PROVIDER;
		const authRequest = await oauth.parseAuthRequest(c.req.raw);
		const user = await currentUser(c);
		if (!user) {
			const here = new URL(c.req.url);
			return c.redirect(`/login?next=${encodeURIComponent(here.pathname + here.search)}`);
		}
		// MCP clients ask for the scopes the resource requires, which is only "read",
		// so "write" would never be offered. Offer it anyway; the user can untick it.
		const offered = authRequest.scope.includes("write")
			? authRequest
			: { ...authRequest, scope: [...authRequest.scope, "write"] };
		const remember = rememberFor(c, user);
		// A remembered approval skips this page only if it covered everything offered.
		// An older read-only approval shows the page again, so the user can allow changes.
		if (await oauth.isConsentRemembered(c.req.raw, offered, remember)) {
			if (!(await mayGetAccess(c.env.DB, user.id))) return tooManyConnections(c, user.id);
			const { redirectTo } = await oauth.completeAuthorization({
				request: authRequest,
				userId: user.id,
				metadata: {},
				scope: offered.scope,
				props: { userId: user.id },
			});
			return c.redirect(redirectTo);
		}
		// Connecting an assistant gives it lasting access, so not with just an old session.
		const { pathname, search } = new URL(c.req.url);
		const confirm = await confirmFirst(c, pathname + search);
		if (confirm) return c.redirect(confirm);
		const details = await oauth.describeConsent(offered);
		const consent = await oauth.beginConsent(authRequest);
		const response = await c.html(
			<ConsentPage details={details} handle={consent.handle} user={user} />,
		);
		consent.headers.forEach((value, key) => response.headers.append(key, value));
		return response;
	} catch (error) {
		return authorizeError(c, error);
	}
});

app.post("/authorize", async (c) => {
	try {
		const oauth = c.env.OAUTH_PROVIDER;
		const user = await currentUser(c);
		if (!user)
			return c.html(<ErrorPage message="You were signed out. Start connecting again." />, 401);
		const form = await c.req.formData();
		const handle = field(form, "handle");
		if (form.get("decision") !== "approve") {
			const denied = await oauth.denyConsent(c.req.raw, handle);
			return new Response(null, { status: 302, headers: denied.headers });
		}
		const approved = await oauth.approveConsent(c.req.raw, handle, {
			scope: form.getAll("scope").filter((value) => typeof value === "string"),
			remember: rememberFor(c, user),
		});
		if (!(await mayGetAccess(c.env.DB, user.id))) return tooManyConnections(c, user.id);
		const { redirectTo } = await oauth.completeAuthorization({
			request: approved.request,
			userId: user.id,
			metadata: {},
			scope: approved.request.scope,
			props: { userId: user.id },
		});
		logSecurity("assistant_connected", { userId: user.id });
		approved.headers.set("Location", redirectTo);
		return new Response(null, { status: 302, headers: approved.headers });
	} catch (error) {
		return authorizeError(c, error);
	}
});
