---
version: 1
slug: "src-pages-index-astro"
primary_target: "src/pages/index.astro"
related_targets: []
---

# indebtio.com landing page

Scope: the single landing page at indebtio.com (src/pages/index.astro). Mode: Persuade.
Audience: everyday AI users who lend money informally (PRODUCT.md). Job: understand that Indebtio lives in their assistant, then add the connector.
Proof on hand: none beyond the product itself. The example transcript, names and amounts are synthetic and labelled "Example". No testimonials, logos or numbers.
Constraints: honest status line (debts and reminders not shipped yet); WCAG 2.2 AA; no third-party requests.

## Direction contract

THESIS: The page is a ledger kept by a conversation. It refuses the category default of a SaaS hero with a product screenshot and three feature cards: the mechanism (a chat with visible tool calls that ends in ledger lines) is the demonstration.

OWN-WORLD: White paper, near-black ink, neutral greys, hairline rules instead of cards; IBM Plex Sans for prose, IBM Plex Mono only for data (addresses, tool calls, amounts); one burnt-orange signal for the primary action, the cursor and amounts owed; the dotted-leader ledger line as the single signature.

STORY: The visitor reads that their AI can keep track of money they lent, sees it happen in a real-looking conversation, sees the calm page the other person gets, reads the ground rules (free, private, open source, not a collector), and copies the connector address.

FIRST VIEWPORT: Left-aligned two-line headline at clamp(2.25rem..3.25rem), a one-paragraph lede, then the working action: the connector address in a mono field with a signal-orange Copy button and a link to setup steps, then the early-preview status line; the transcript begins inside the desktop fold (about 620px down at 1440x900), so the mechanism is visible on arrival.

FORM: Pinned whole by the user's approval of DESIGN.md ("Technical and minimal", answered in the direction question; "do it" to building from DESIGN.md's landing outline). seed: none (pinned)

FINISH: "unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance"
