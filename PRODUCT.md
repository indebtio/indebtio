# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

**Primary:** everyday AI users, meaning people who use Claude, ChatGPT or similar assistants daily and lend or borrow money informally with friends, family or flatmates. Their job is to remember who owes what, and to remind people without making it awkward.

**Secondary:** developers who build on the REST API, SDK and webhooks, served through indebtio.com/docs rather than the main pages.

**Also affected:** the debtor. They never signed up and have no account, and they see one page per debt, opened from a link the creditor shares.

## Product Purpose

Indebtio records money owed in both directions, schedules kind reminders, and gives the other person a simple page where they can see the balance, confirm it, report a payment, propose a plan or dispute it. It facilitates and documents. It is **not** a debt collector, never handles money and never takes legal action. Success means debts get settled without damaging relationships.

## Positioning

**It lives in your AI assistant.** There's no app to learn: you tell your assistant *"Tom borrowed €200 today, remind him gently on the 1st"*, and the assistant records it and handles the nudges through Indebtio's MCP tools. Free, private (EU-hosted, debtor stored by display name only) and open source (AGPL-3.0) support that claim, but aren't the headline.

## Operating Context

- **Creditors** work inside their assistant: Claude, Claude Code, ChatGPT, Cursor or any MCP client, connected to `https://indebt.io/mcp`. The only creditor web pages are sign-in (passkeys, recovery codes, Google), the OAuth consent page and account security.
- **Reminders** are sent by the creditor themselves: Indebtio prompts them with web push and hands over a drafted message plus the debt link to paste into WhatsApp, iMessage or similar.
- **Debtors** open `indebt.io/d/<token>` on their phone, usually from a chat app, and need a 6-digit code to act.
- **Domains:** indebtio.com is the landing page and docs; indebt.io is the app.
- **Language:** English only.

## Capabilities and Constraints

- **Free to run:** nothing may add a per-user or per-message cost (no SMS, paid email, server-side AI or payment processing). Everything runs on Cloudflare's free tier.
- **Shipped:** sign-in with passkeys, Google and recovery codes, OAuth consent for MCP clients, debts in both directions, payments in any currency (converted with ECB rates), reminders with a cap of one per debt per 7 days, the daily briefing, the debtor page with acknowledgment (typed name and checkbox), disputes as a message thread, payment plans, export and automatic deletion, splitting a bill, a view per person with one payment over several debts, how to pay on the debt page (IBAN, payment link, SEPA QR code), a private calendar feed, cards inside the chat (MCP Apps), a REST API, SDK/CLI, webhooks and docs.
- **No country-specific law:** it's a tool for saving debts and following up on them. It doesn't apply or estimate legal rules, such as how long a debt can be claimed.
- **Not in v1:** interest and fees, automatic sending to debtors, group debts, cross-border debts, attachments, Sign in with Apple, business accounts.
- **Terminology:** "debt" for any amount owed; "creditor" and "debtor" in docs and code, but plain words in UI copy ("you lent", "owes you", "you owe").

## Brand Commitments

- **Name:** Indebtio. **Domains:** indebtio.com and indebt.io.
- **Voice:** short, plain and kind. It never threatens, and debtor-facing copy is calm and neutral.
- **Disclaimer required:** Indebtio keeps records; it doesn't collect debts or give legal advice.
- **Visual direction:** recorded in DESIGN.md ("passbook green": deep green and mint, the coin-halves logo, the ledger line). Chosen by the owner on 2026-12-17 over the earlier terminal-style look, which read as a developer tool.
- **Audience priority:** the landing page speaks to everyday people first; developer setup sits behind per-client disclosures.

## Evidence on Hand

- The live app at indebt.io (sign-in and consent pages), the public repo github.com/indebtio/indebtio, and the AGPL-3.0 license.
- **No** users, testimonials, logos, press, usage numbers or pricing exist. Never invent any of them.

## Product Principles

1. The assistant is the interface. Web pages exist only where an assistant can't help.
2. Fair to the person who never signed up: minimal data and calm pages.
3. Free to run, forever. If it costs money per user, it doesn't ship.
4. Facilitate, don't adjudicate. Record what both sides say; never decide who is right.
5. International by design. Any currency, any timezone, and no rules tied to one country.

## Accessibility & Inclusion

WCAG 2.2 AA on every page: contrast, full keyboard use, visible focus, screen-reader labels and reduced motion. Debtor pages must work well on small phones and slow connections.
