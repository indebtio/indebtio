# Indebtio design direction

**Technical and minimal.** Indebtio should feel like a well-made developer tool that a normal person can still read: precise, quiet, honest about what happens. The product is a record of money between people, so the design borrows from the oldest technical form for that, the **ledger**, and renders it like a terminal would.

Applies to indebtio.com (landing and docs) and every page on indebt.io (sign-in, consent, account, and later the debtor page). Tokens, fonts and shared components live in `packages/brand/brand.css`; `pnpm brand` copies them to `apps/worker/public/brand/`.

## Principles

1. **Show the mechanism.** Don't illustrate what Indebtio does; show it: a real chat transcript with the tool calls visible, a real debt page, a real ledger line. No stock imagery, no abstract illustrations, no 3D blobs.
2. **One signature: the ledger line.** Names and amounts set in monospace with dotted leaders and tabular figures:
   `Lars Nielsen ·········· 2.000,00 DKK`
   It appears on the landing page, in the debt page and in examples. It is the brand's one recognizable device; nothing else competes with it.
3. **Calm, especially toward debtors.** No red alarms, no urgency patterns, no countdowns. Owed money is information, not an emergency.
4. **Few elements, exact spacing.** Whitespace and alignment do the work that boxes, shadows and colour usually do.

## Type

Self-hosted (no third-party font requests, for privacy), WOFF2, Latin + Latin Extended subset so Danish æ ø å and other European names render correctly.

| Role | Font | Notes |
| --- | --- | --- |
| Text and UI | **IBM Plex Sans** 400/500/600 | Engineered, neutral, open license (OFL). Not the default AI choice. |
| Ledger, amounts, code, wordmark | **IBM Plex Mono** 400/500 | Tabular by nature; carries the signature. |

Scale (rem, 1rem = 16px): 0.8125 · 0.875 · 1 · 1.125 · 1.375 · 2 · 2.75. Body 1rem / 1.6. Headings 600, tight leading (1.15), no all-caps headings. Amounts always `font-variant-numeric: tabular-nums`. Numbers and dates formatted with `Intl` for the reader's locale (2.000,00 DKK in Danish, DKK 2,000.00 in English).

## Colour

Neutral greys do almost everything. One accent, used rarely and only with meaning.

| Token | Light | Dark | Use |
| --- | --- | --- | --- |
| `--paper` | `#FFFFFF` | `#0F0F10` | Page background |
| `--ink` | `#111113` | `#ECECEE` | Text |
| `--ink-2` | `#5B5B63` | `#A0A0A8` | Secondary text |
| `--rule` | `#E4E4E7` | `#26262A` | Hairlines, borders |
| `--tint` | `#F6F6F7` | `#17171A` | Code blocks, transcript background |
| `--signal` | `#C2410C` | `#FF7A33` | The accent: the primary action, the cursor, an outstanding balance. Never decoration. |
| `--ok` | `#1F7A4D` | `#4CC38A` | Settled, confirmed |
| `--danger` | `#B42318` | `#FF8A7A` | Errors and real warnings (few recovery codes left, unverified app) |

Contrast: all text pairs meet WCAG AA; body text meets AAA. No gradients. No coloured side borders. No tinted cards.

## Layout and components

- **Grid:** 8px spacing scale. Content column 680px for reading; landing sections may go to 1040px. Left-aligned by default; centred text only for very short lines.
- **Rules, not cards:** sections are separated by 1px hairlines and space. A box (1px `--rule` border, 6px radius) only where something is genuinely a separate object: a transcript, the debt page preview, a form.
- **No shadows.** Elevation is not a concept here.
- **Buttons:** primary = `--ink` background with `--paper` text (or `--signal` for the single most important action on a page); secondary = 1px `--rule` border. 44px tall, 6px radius, 500 weight, sentence case.
- **Transcript component:** a monospace block on `--tint` with two speakers (`you` and the assistant's name, e.g. `claude`) and visible tool calls (`→ create_debt(...)`, `← ok`). Used on the landing page and in docs.
- **Ledger component:** name, dotted leader, right-aligned amount and currency. Settled rows in `--ink-2` with the amount struck through and `--ok` "settled".
- **Focus:** 2px `--signal` outline with 2px offset on every interactive element. Visible, never removed.

## Motion

Almost none. A blinking block cursor at the end of the transcript, and 120ms opacity transitions on hover. Everything off under `prefers-reduced-motion`.

## Voice

Short, plain, concrete. Name the thing, then stop.

- Yes: "Lent someone money? Let your AI keep track and nudge them kindly." "Indebtio doesn't collect debts. It keeps the record."
- No: "Revolutionize", "seamless", "unlock", "supercharge", "effortless", "AI-powered", exclamation marks, emoji.

English and Danish from the start; copy is written to translate cleanly (no puns that only work in English).

## Explicitly avoided (the AI-slop list)

Purple/blue gradients; glassmorphism; glowing blobs; beige "AI paper" palettes with italic serif headlines; three feature cards with icons in a row; bento grids; testimonials we don't have; fake logos ("trusted by"); stat counters; hero illustrations; emoji in UI; centred everything; oversized rounded cards; shadows on everything; "Get started for free" + "Book a demo" button pairs.

## indebtio.com landing page outline

1. **Header:** `indebtio` wordmark in Plex Mono, lowercase. Links: How it works · Connect · GitHub (Docs once they exist).
2. **Hero (left-aligned):** headline, one-sentence subline, the MCP URL `https://indebt.io/mcp` in a mono field with a copy button, and "Works with Claude, ChatGPT, Cursor and any MCP client."
3. **Transcript:** a real example conversation creating a debt and scheduling a nudge, tool calls visible.
4. **What the other person sees:** a preview of the debt page with the ledger line, the acknowledge and "I paid" actions, and the calm tone.
5. **How it works:** four numbered steps as plain text with hairlines between: connect, tell your assistant, share the link, nudge when it's time.
6. **Principles:** a definition list, not cards: Free (no ads, nothing to pay), Private (EU-hosted, name only), Open source (AGPL), Not a debt collector.
7. **Connect your assistant:** short per-client setup instructions (Claude, ChatGPT, Cursor, others).
8. **Footer:** "Indebtio keeps records. It doesn't collect debts or give legal advice." · GitHub · conduct@indebt.io · AGPL-3.0.
