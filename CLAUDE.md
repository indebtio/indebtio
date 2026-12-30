# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What Indebtio is

A free, open-source (AGPL-3.0) debt tracker whose main interface is the user's own AI assistant, connected over MCP. It records debts, schedules reminders that the creditor sends themselves, and gives each debtor an account-free web page. It is **not** a debt collector. The product spec lives in a Claude Doc: https://claude.ai/artifact/WMStJg2N4j8nUisBFsNF8Q

Non-negotiable product rules that shape code decisions:
- **Free to run:** no feature may add a per-user or per-message cost (no SMS, paid email, server-side LLM calls or payment processing). Stay within Cloudflare's free tier.
- **The assistant is the UI.** Creditor web pages exist only for sign-in, consent and account security. New capabilities are MCP tools first. The REST API and SDK planned for later milestones must sit on the same core logic.
- **Debtors never signed up:** store only a display name, no contact details. Keep debtor-facing copy calm and neutral.
- Domains: `indebt.io` is the app (MCP at `/mcp`); `indebtio.com` is the landing page and docs.

## Commands

Run from the repo root (pnpm workspace; Node 22/24/26):

```sh
pnpm setup      # install, create apps/worker/.dev.vars with random secrets, migrate local DB
pnpm seed       # sample account in the local DB, made with the core code (apps/worker/scripts/seed.ts)
pnpm dev        # cf dev on http://localhost:5173
pnpm test       # Vitest inside the Workers runtime
pnpm check      # cf workers types + type-aware lint + format check (vp check)
pnpm inspector  # MCP Inspector, point it at http://localhost:5173/mcp
pnpm brand      # copy packages/brand (CSS, fonts) into apps/worker/public/brand; pnpm check fails if stale
```

Inside `apps/worker`:

```sh
pnpm vp fmt                                  # format (tabs)
pnpm vp test test/oauth-mcp.test.ts          # one test file
pnpm vp test -t "rejects MCP requests"       # tests matching a name
pnpm db:migrate                              # apply migrations to the local DB
pnpm db:migration <name>                     # new empty migration file
```

## Tooling conventions

- Use the **`cf` CLI** with `cloudflare.config.ts`, never Wrangler or a `wrangler.jsonc`. Translate Wrangler examples from docs; discover commands with `cf cli search "<task>"`.
- The toolchain is **Vite+** (`vp`): `vite-plus` replaces vite/vitest imports (`import { it } from "vite-plus/test"`). Lint is oxlint (type-aware), formatting is `vp fmt`.
- `cf d1` commands need a database **ID**, not a binding name. Locally the D1 binding uses the fixed ID `00000000-0000-4000-8000-000000000001` (see `LOCAL_DB_ID` in `apps/worker/cloudflare.config.ts` and the `db:migrate` script). Production uses an auto-provisioned EU database.
- Binding types are generated into `apps/worker/.cloudflare/types/` (`cf workers types`, run by `pnpm check`); the global `Env` type comes from there.
- Commits need a DCO sign-off (`git commit -s`); CI rejects PRs without it.

## Deploying

Production is the Worker `indebtio` on the custom domain `indebt.io`, with the EU D1 database `indebtio` (ID `7e4f1f09-e617-4af9-a665-9e4d19858cb9`). From `apps/worker`, after `cf auth login`:

```sh
pnpm db:migrate:production   # apply new migrations first
cf deploy                     # build and deploy (mode "production")
```

Pushes to `main` deploy automatically: the `deploy` job in `.github/workflows/ci.yml` runs the production migrations, then `cf deploy` for the worker, `apps/site` and `apps/uptime`, using the repo secret `CLOUDFLARE_API_TOKEN` and variable `CLOUDFLARE_ACCOUNT_ID`. A plain `cf deploy` keeps the secrets already stored.

Production secrets (`SESSION_SECRET`, `CONSENT_SECRET`, `GOOGLE_CLIENT_SECRET`, `LINK_KEY`, `VAPID_PRIVATE_JWK`, `OPERATOR_USER_ID`) are stored in Cloudflare and are not kept anywhere in the repo. Set or rotate them with `cf deploy --secrets-file <file>` or `cf workers secrets update`. Rotating `SESSION_SECRET` signs everyone out; rotating `LINK_KEY` means stored debt links can't be read back (reminders ask for `regenerate_access`) and webhook secrets change; rotating `VAPID_PRIVATE_JWK` ends every push subscription. `scripts/setup.mjs` shows how each is generated.

## Workspace layout

- `apps/worker`: the app at indebt.io (everything below).
- `apps/site`: the landing page at indebtio.com. Astro, fully prerendered, deployed as Worker `indebtio-site` with `cf deploy` from `apps/site` (`pnpm dev` there runs on :4321).
- `server.json`: Indebtio's entry in the official MCP registry. After changing it, raise its `version` and run the "Publish to the MCP registry" workflow.
- `listings`: the texts, package, test cases and pictures for the ChatGPT and Claude directories, and the reviewers' sample data. Update them when a tool changes.
- `packages/sdk`: the TypeScript client and `indebtio` command line. `openapi.json` is a snapshot of what the app serves, and `src/generated.ts` is made from it. After changing the API: `pnpm --filter @indebtio/worker exec vp test test/openapi.test.ts -u`, then `pnpm --filter @indebtio/sdk generate`. The docs at indebtio.com/docs are made from the same file.
- `packages/brand`: design tokens, IBM Plex fonts and shared components (`brand.css`). The site imports it directly; the worker serves a copy from `public/brand/`. Design rules are in `DESIGN.md`, product facts in `PRODUCT.md` (both used by the Impeccable design plugin).

## Architecture (apps/worker)

One Worker serves everything. `src/index.ts` exports an `OAuthProvider` (`@cloudflare/workers-oauth-provider`) that is both the OAuth 2.1 authorization server and the MCP resource server:

- **`/mcp`** (`apiRoute`): the provider validates the bearer token (bound to the resource `PUBLIC_URL/mcp`), then `createMcpHandler` from `agents/mcp/server` serves a **stateless** MCP server. `src/mcp/server.ts` builds a fresh `McpServer` (`@modelcontextprotocol/server` v2) per request; tools read the signed-in user with `getMcpAuthContext().props.userId` and keep all state in D1. Every request needs scope `read`; tools that change data should check `write`.
- **Everything else** (`defaultHandler`) is the Hono app in `src/web/app.tsx`: sign-in, account and the `/authorize` consent flow. The provider injects `env.OAUTH_PROVIDER` (OAuth helpers). `/authorize` sends signed-out users to `/login?next=…`, then shows a per-client consent page (`beginConsent`/`approveConsent`, remembered with `CONSENT_SECRET` until the user disconnects an assistant, which raises `users.consent_version`) and calls `completeAuthorization` with `props: { userId }`.
- **Sign-in** (no passwords, no email): passkeys via `@simplewebauthn/server` (`src/auth/passkeys.ts`; the browser side is `public/js/auth.js` using native WebAuthn JSON helpers), optional Google OIDC (`src/auth/google.ts`, enabled when `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` are set), and single-use recovery codes stored as SHA-256 hashes.
- **Sessions** are rows in D1 (`sessions`), named by a signed cookie, so signing out or removing a passkey really ends them (`currentUser` in `src/auth/session.ts`). Anything that gives lasting access or can't be undone (sign-in methods, API keys, connecting an assistant, export, deleting the account) first asks for a sign-in from the last 10 minutes (`confirmFirst` in `app.tsx`). **Flow state is a stateless signed cookie** (`src/crypto.ts` `signToken`/`verifyToken`, HMAC with `SESSION_SECRET`, a `purpose` string per use). Passkey challenges and Google state live in a 10-minute `__Host-indebtio-flow` cookie, not in KV. This is deliberate: KV's free tier allows only about 1,000 writes a day, and the OAuth provider already needs KV (`OAUTH_KV`) for grants and tokens.
- **Request guards** in `app.tsx`: an Origin check on every non-GET request (CSRF), the `AUTH_RATE_LIMIT` binding on `/auth/*` by IP (`DEBT_RATE_LIMIT` does the same for new debts and `MCP_RATE_LIMIT` for assistants' requests, per user), daily limits so one person can't use up the free tier (`src/core/limits.ts`: assistants registering, connecting and renewing access, new accounts, changes per user (counted in `requireWrite`), and answers and abuse reports on each debt page; partly called from `src/index.ts`, because the provider answers those routes), and security headers (CSP, no framing, no referrer, no caching). Changes to who can get into an account are logged with `logSecurity` (`src/auth/log.ts`), ids only. Pages are Hono JSX, which escapes values; this matters because OAuth client names are attacker-controlled.
- **Debts** (Milestone 2): domain logic lives in `src/core/` (debts, payments, thread, briefing, access codes, name lookup), shared by the MCP tools in `src/mcp/debt-tools.ts` and the debt page `src/web/debtor.tsx` at `/d/<token>`. Errors the person can fix are `DomainError`s with plain messages. Every write also appends to `debt_events`, the timeline.
- **Money rules live in the database** (`migrations/0004_money_rules.sql`, updated in `0005_undo_payment.sql`): triggers refuse overpayment, changes to a closed debt and deciding a payment twice, because a check in JavaScript can be out of date by the time it writes. Run changes to debts or payments through `commit()` (`src/core/commit.ts`), which turns a refusal into a `DomainError`. Change totals relative to the stored value, never by writing back a number read earlier. An undone payment (`undone_at`) keeps its row as `rejected`, and undoing the one that settled a debt reopens it. `test/money-races.test.ts` covers simultaneous requests.
- **Built for assistants:** tool results carry `now` (today in the user's timezone) and `nextSteps`; debts can be addressed by `person` name, where every word has to match (a shared first name must never put a payment on the wrong person's debt); `requestId`/`confirmDuplicate` stop repeats. Language guidance is shared text in `src/mcp/context.ts`. Write instructions and tool descriptions as facts about the tool, not rules for how the assistant behaves: the Claude directory refuses those.
- **Tool labels:** every tool has a `title` and `annotations: READS`, `ADDS` or `CHANGES` (`src/mcp/context.ts`); the Claude and ChatGPT directories require them. When a tool's behaviour changes, also update the user guide (`apps/site/src/pages/guide.astro`).
- **People and bills:** `src/core/people.ts` has where the user stands with one person and one payment spread over several debts (`payments.spread_minor` holds the whole amount). `src/core/bills.ts` splits a bill into one debt per person through `createDebts`, all or nothing. A debt always has one creditor and one debtor.
- **How to pay** (`src/core/pay.ts`): shown on the debt page after the code, set only on `/account/pay` behind a fresh sign-in, never through a tool, because the other person's text reaches the assistant and must not be able to change where money goes. Tools only say whether it's set. Payment links must be on the `PAY_SITES` list.
- **Calendar** (`src/core/calendar.ts`): an iCalendar feed at `/c/<token>.ics`. Only the token's hash is stored, and it's made only on `/account`.
- **Cards in the chat** (`src/mcp/card.html`, `card.ts`): one MCP Apps page, without a library, for the tools with `_meta: SHOWS_CARD`. It draws the tool's result and its buttons call the same tools. Everything from people goes in as text, never HTML. Hosts without MCP Apps use the tool's text, so nothing may be only in the card.
- **Reminders** (Milestone 3): `src/core/reminders.ts`, fired by the `scheduled()` handler every 15 minutes (`src/cron.ts`). Indebtio never contacts the other person: a due reminder becomes a *nudge* the user sends themselves from the share page `/n/<id>`. A reminder can also follow the accepted payment plan (`follows_plan`), skipping installments already paid. The server enforces one active reminder per debt, at most one nudge per debt per 7 days, 08:00–21:00 local time, and pauses on disputes and abuse reports. Debt links are stored encrypted (`LINK_KEY`) so `{link}` can be filled in; codes stay hash-only.
- **Abuse reports** (`src/core/abuse.ts`): anyone with the debt page's link can report, without the code, because the person reported is the one who hands it out. A report pauses the debt's reminders and waits on `/admin` (`src/web/admin.tsx`), where the operator lets reminders resume, keeps them paused or blocks the account. A debt with a report waiting can't be deleted on its own. Three debts with a report waiting stop an account from making new debt pages. `/admin` sits behind the Cloudflare Access application "Indebtio admin" (who may enter is set there); `src/auth/access.ts` also checks its token against `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD` in `cloudflare.config.ts`, and answers 404 without a valid one. It is open under `pnpm dev`. The secret `OPERATOR_USER_ID` (optional) is the operator's own account, whose devices get a push for each new report.
- **Deleting and exporting** (`src/core/retention.ts`, `src/core/export.ts`): the cron job deletes closed debts after the user's retention period, never less than 30 days after giving notice (`deletion_warned_at`). Deleting a whole account is only on `/account`, not an MCP tool, because the other person's messages reach the assistant.
- **Free-tier query limit:** one request or cron run may make 50 D1 queries. A `db.batch()` counts as one, so batch reads and writes instead of querying in a loop. Requests to other servers are limited to 50 as well, so each cron job has a share (`MAX_PUSHES` in `reminders.ts`) and leaves the rest for the next run.
- **Rates** (Milestone 4): the cron job fetches ECB rates into `fx_rates` (`src/core/rates.ts`). A payment in another currency stores both amounts, and `converted_minor` is what counts. Indebtio applies no country-specific law.
- **REST API** (Milestone 5, `src/api/`) at `/api/v1`: `routes.ts` maps each route to an MCP tool and runs that tool's own handler and input schema, so a new tool needs a route there. `schemas.ts` describes the answers for `/api/v1/openapi.json`, and `test/api.test.ts` checks real answers against it. Personal API keys (`src/db/api-keys.ts`) are stored hashed and made only on `/account`, never through the assistant.
- **Webhooks** (`src/core/webhooks.ts`): database triggers (`0011_webhooks.sql`) queue a delivery for each event, so a new event type needs a change there. Sent at once from the debt page, retried by cron, signed with a secret derived from `LINK_KEY`. They carry only ids, and are set up only through the REST API.
- **Uptime:** the Worker `indebtio-uptime` (`apps/uptime`) checks both sites every 15 minutes and emails the address in its secret `ALERT_EMAIL`, which must be a verified Email Routing destination. `.github/workflows/uptime.yml` runs `scripts/uptime.sh` as a second check from outside, but GitHub often skips scheduled runs.
- **Web Push** is hand-rolled in `src/core/push.ts` (VAPID JWT + RFC 8291 aes128gcm) with WebCrypto, no library. Browsers subscribe from the account page (`public/js/push.js`, service worker `public/sw.js`).
- **English only:** pages, results and errors are English, with no i18n layer. The assistant speaks the user's language and drafts messages in it.
- **Data access** is plain SQL over D1 in `src/db/*.ts` (no ORM). Schema changes go in numbered files in `apps/worker/migrations/`; never edit a merged migration.

## Testing notes

- `vitest.config.ts` passes fixed secrets through `miniflare.bindings` (tests never read `.dev.vars`) and applies all migrations through `test/apply-migrations.ts`.
- `test/oauth-mcp.test.ts` is the end-to-end template. It drives dynamic client registration, `/authorize` with PKCE, recovery-code sign-in, consent, the token exchange and then MCP JSON-RPC calls, using a small cookie-jar `Browser` helper. Passkeys can't be exercised without a real authenticator, so tests sign in with recovery codes.
- Requests to `/mcp` in tests must set a `Host` header (`localhost:5173`): the MCP handler rejects requests without one, and test `Request`s don't add it.
