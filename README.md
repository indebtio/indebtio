# Indebtio

**Keep track of money people owe you, and nudge them kindly, from your own AI assistant.**

Indebtio is a free, open-source debt tracker that lives inside AI assistants like Claude, ChatGPT and Cursor. You tell your assistant *"Lars borrowed 2,000 kr. today, remind him gently on the 1st of each month"*, and Indebtio records it, schedules the nudges and gives Lars a simple page where he can see what he owes, confirm it, report a payment or propose a plan.

Indebtio is **not** a debt collector. It keeps records and helps people remind each other; it never collects money or takes legal action.

- **AI-first:** the interface is your assistant, connected over [MCP](https://modelcontextprotocol.io) at `https://indebt.io/mcp`.
- **Free to run:** everything fits Cloudflare's free tier. No SMS, no paid email, no server-side AI.
- **Private:** debtors are stored by display name only, data stays in the EU, closed debts are deleted automatically.
- **Open source:** AGPL-3.0. [Host it yourself](SELF-HOSTING.md) on your own Cloudflare account.

> Status: live at [indebt.io](https://indebt.io). Debts, payments, plans, reminders, the debtor page, the REST API, webhooks and the [SDK and command line](https://indebtio.com/docs) all work.

## Quick start (local development)

Requirements: Node.js 24 (or 22/26) and pnpm. No Cloudflare account is needed for local development.

```sh
pnpm setup   # install, create local secrets, set up the local database
pnpm seed    # optional: a sample account with debts to look at
pnpm dev     # http://localhost:5173
pnpm test    # tests run inside the Workers runtime
```

Connect an MCP client to `http://localhost:5173/mcp`. To try the tools by hand, run `pnpm inspector` and point the MCP Inspector at that URL.

## Repository layout

| Path | What it is |
| --- | --- |
| `apps/worker` | The app at indebt.io: MCP server, OAuth, sign-in and debtor pages, REST API, webhooks and cron jobs |
| `apps/site` | The landing page and docs at indebtio.com (Astro) |
| `apps/uptime` | A small Worker that checks every 15 minutes that both sites work, and emails if not |
| `packages/sdk` | The TypeScript client and `indebtio` command line, on npm as `@indebtio/sdk` |
| `packages/brand` | Design tokens, fonts and shared styles used by both |
| `scripts/` | Developer scripts such as `setup.mjs` |

## Contributing

Contributions are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md); every commit needs a DCO sign-off (`git commit -s`).

## License

[AGPL-3.0-only](LICENSE). If you run a modified version as a service, you must publish your changes.
