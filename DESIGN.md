# Indebtio design direction

**Passbook green.** Indebtio is a record of money between people who know each other, so it should feel like a well-kept savings passbook: a deep green cover, calm paper inside, figures you can trust. Warm and plain enough for anyone who lent a friend money, exact where the numbers are. It replaced an earlier terminal-style look (December 2026) that read as a developer tool.

Applies to indebtio.com (landing and docs) and every page on indebt.io (sign-in, consent, account, the debt page). Tokens, fonts and shared components live in `packages/brand/brand.css`; `pnpm brand` copies them to `apps/worker/public/brand/`.

## Logo

- **The mark** (`packages/brand/mark.svg`): two halves of one coin, offset, one lent and one returned. Mint `#BFE8D2` on green, green on paper.
- **App icon** (`packages/brand/logo.svg`, favicons in each app's `public/`): the mark in mint on a deep green square.
- **Wordmark** (`packages/brand/wordmark.svg`): the mark followed by INDEBTIO in capitals, Archivo ExtraBold drawn as outlines, so no font is loaded for it. Shared CSS: `.wordmark`; the coin takes `--mark`, the letters take the ink. Capitals are for the logo only; in text the name is "Indebtio". No slab serif and no monospace in the logo, and nothing that singles out the word "debt".

## Principles

1. **Show the mechanism.** Don't illustrate what Indebtio does; show it: a real chat transcript, a real debt page, a real ledger. No stock imagery, no abstract illustrations.
2. **Two signatures, both about money.**
   - The **ledger line**: name, dotted leader, tabular amount in Plex Mono. `Tom owes you ········· 200.00 EUR`. Used only for money; other label/value pairs are plain rows (`.facts`).
   - The **coin**: the logo's coin as a status mark. Empty ring = open, half = partly paid, full green = settled. Always paired with text or an accessible label, never colour alone.
3. **Calm, especially toward debtors.** No red alarms, no urgency patterns, no countdowns. Owed money is information, not an emergency: owed amounts are ink at weight 500, never an accent colour. On the debtor page every answer is an equal button.
4. **Green is a surface, not a highlight.** Deep green frames the experience (the header, the band behind every page's title, the footer). Inside, paper and ink do the work.

## Type

Self-hosted (no third-party font requests, for privacy), WOFF2, Latin + Latin Extended subset so Danish æ ø å and other European names render correctly.

| Role | Font | Notes |
| --- | --- | --- |
| Headings, text, UI | **IBM Plex Sans** 400/500/600 | Headings 600, tight leading (1.05 to 1.15), tracking -0.02 to -0.03em. |
| Amounts, ledger lines, addresses, code | **IBM Plex Mono** 400/500 | Only for data. Never as a "technical" costume for prose or headings. |

Scale (rem, 1rem = 16px): 0.8125 · 0.875 · 1 · 1.125 · 1.375 · clamp(1.75–2.5) · clamp(2.5–3.75). Body 1rem / 1.6. No all-caps headings. Amounts always `font-variant-numeric: tabular-nums`, formatted with `Intl` in English.

## Colour

| Token | Light | Dark | Use |
| --- | --- | --- | --- |
| `--paper` | `#FBFCFB` | `#07130F` | Page background |
| `--ink` | `#0D1A15` | `#E6EFEA` | Text, including body text |
| `--ink-2` | `#4A5A53` | `#9FB3AA` | Secondary text and metadata only |
| `--rule` | `#DFE6E2` | `#1C2D26` | Hairlines |
| `--rule-strong` | `#7C8C85` | `#5D7369` | Field and secondary-button borders (≥3:1 against paper) |
| `--tint` | `#EEF4F1` | `#0D1D17` | Transcript, context boxes, the debtor-page band |
| `--brand` | `#002B1F` | `#002B1F` | The green surface (`.on-brand`) |
| `--mark` | `#002B1F` | `#BFE8D2` | The coin: logo, status marks, checkboxes. Mint on `.on-brand` |
| `--mint` | `#BFE8D2` | `#BFE8D2` | The accent on green: the mark, the primary button on green, the status dot |
| `--signal` | `#002B1F` | `#BFE8D2` | The primary action on paper (on `.on-brand` it becomes mint) |
| `--focus` | `#0F7B57` | `#BFE8D2` | Focus rings |
| `--ok` | `#1F7A4D` | `#4CC38A` | Settled, confirmed |
| `--danger` | `#B42318` | `#FF8A7A` | Errors only |

`.on-brand` remaps the tokens for green surfaces (ink becomes `--on-brand` `#F3F7F5`, secondary text `#B9CDC4`), so components work unchanged on green. `.on-paper` sets them back for a sheet of paper lying on green. No gradients, no tinted cards, no coloured side borders.

## Layout and components

- **One frame for both products** (in `brand.css`): `.wrap` is 1120px with one left edge. The header has the wordmark on the left and at most three links on the right: How it works, Add to your assistant, Your account. Phones keep only the most useful one. The account page has Sign out instead, the debt page only "What is Indebtio?", and sign-in and consent have no links, so nobody leaves by accident. The page's title sits on green under the header. The footer is green.
- **App pages come in two shapes** (`Layout` in `apps/worker/src/web/pages.tsx`). A page with one task puts the title on green and the task on a `.sheet` of paper beside it, like the landing hero and its example book. On wide screens the green ends partway down the sheet and the page goes on in paper, so a short page is never all green. A page with several subjects (account, admin) continues on paper in rows. On phones the sheet takes the full width under the title.
- **Rows** (`.row`): the heading and its explanation on the left, the controls or content on the right, a hairline between rows. The landing page's lower sections use them too.
- **Grid:** 8px spacing scale. Every grid track is `minmax(0, 1fr)` so ledger lines truncate instead of overflowing on phones. On the debt page they wrap instead, and a note over 20 characters gets its own paragraph, so nothing the debtor needs is cut off.
- **Sections** are separated by space and a hairline aligned with the content. The one exception is the page's peak (the debtor-page preview), which sits on a full-width `--tint` band.
- **Boxes** (8px radius) only for genuinely separate objects: the example book, the transcript, the debt page, forms, notices. No shadows.
- **Developer docs** (`apps/site/src/layouts/Docs.astro`, `docs.css`): a menu on the left that stays in view and marks the section being read, the text on the right. On phones the menu folds into "On this page". Code sits in a `.code` box on `--tint` with a Copy button; lines scroll sideways instead of wrapping. Error codes and API fields are `.fields`: the name on the left, what it means on the right, a hairline between.
- **Buttons:** primary = `--signal` with `--signal-ink`; secondary = 1px `--rule-strong` border. 44px minimum (48px for the hero copy field, 40px for Sign out in the header), 8px radius, 500 weight, sentence case. One primary per view; a page of settings has none. Full width only inside a sheet.
- **Disclosures** (`<details>`) show a chevron that turns when open. The landing page's setup steps are one disclosure per assistant, Claude open by default.
- **Transcript:** a block on `--tint`, speakers in Plex Mono (`you`, `claude`), tool calls visible in muted mono.
- **Focus:** 2px `--focus` outline with 2px offset on every interactive element; mint on green.

## Motion

Almost none: 120ms colour transitions on hover. Everything off under `prefers-reduced-motion`.

## Voice

Short, plain, concrete. Name the thing, then stop. Speak to the person who lent a friend money: "Add Indebtio to your assistant", not "configure the MCP connector". Technical terms (MCP, OAuth, JSON) appear only inside the developer setup disclosures.

- Yes: "Lent someone money? Your AI keeps track." "Indebtio doesn't collect debts. It keeps the record."
- No: "Revolutionize", "seamless", "unlock", "supercharge", "effortless", "AI-powered", exclamation marks, emoji.

English only.

## Explicitly avoided

Purple/blue gradients; glassmorphism; glowing blobs; eyebrow labels above headings; three feature cards with icons in a row; bento grids; testimonials we don't have; fake logos; stat counters; hero illustrations; emoji in UI; centred everything; shadows; monospace prose; security imagery (shields, locks) for a product about trust between friends; any colour that makes an owed amount look like an alarm.

## indebtio.com landing page

1. **Green band:** header and hero: headline, lede, the address in a copy field with a mint Copy button, a link to the setup steps, the early-preview status, and on the right an example "Who owes what" book with coin marks and their key.
2. **You just talk to your assistant:** the example transcript.
3. **What the other person sees** (tint band, the peak): the debt page preview with its title on green and four equal answers.
4. **How it works:** four numbered steps, as a row.
5. **Add Indebtio to your assistant:** the address again (secondary Copy) and one disclosure per assistant.
6. **Common questions:** plain answers, always in view, starting with what Indebtio is. They are also what search engines and assistants quote, so keep them factual.
7. **Green footer:** wordmark, the disclaimer, source, security and conduct links.
