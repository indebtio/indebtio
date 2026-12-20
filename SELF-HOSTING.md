# Hosting your own Indebtio

You can run your own copy on your own Cloudflare account. The free plan is enough. You need a domain on that account, Node.js 24 (or 22/26) and pnpm.

`debts.example.com` stands for your own address below. Choose it before people sign up: passkeys only work on the address they were made on.

## 1. Get the code and make the secrets

```sh
git clone https://github.com/indebtio/indebtio.git
cd indebtio
pnpm setup
mv apps/worker/.dev.vars ../indebtio-secrets.env   # these become your production secrets
pnpm setup                                         # makes new ones for local development
```

Keep `indebtio-secrets.env` out of the repository and back it up somewhere safe, like a password manager. Cloudflare never shows the values again, and a new `LINK_KEY` makes the debt page links you've already shared unreadable in reminders.

## 2. Fill in your own settings

In `apps/worker/cloudflare.config.ts`, change the production values:

| Setting | Change it to |
| --- | --- |
| `domains` | `["debts.example.com"]` |
| `PUBLIC_URL` | `https://debts.example.com` |
| `GOOGLE_CLIENT_ID` | Empty, or your own (see below) |
| `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD` | Empty, or your own (see below) |

The database is created in the EU. To keep it somewhere else, change or remove `jurisdiction` now; it can't be changed later.

Some pages and messages name indebt.io directly. Find them with `git grep -nE "indebt\.io|indebtio\.com" apps/worker` and change at least:

- the MCP address and the support, privacy and terms links in `src/web/pages.tsx`. You are responsible for the data on your copy, so write your own privacy policy.
- the contact address for push services in `src/core/push.ts`
- the account page address in `src/mcp/` and `public/js/push.js`

## 3. Deploy

From `apps/worker`:

```sh
pnpm exec cf auth login
pnpm exec cf deploy --secrets-file ../../../indebtio-secrets.env
pnpm exec cf d1 list                              # find the ID of the database "indebtio"
pnpm exec cf d1 migrations apply <database-id>
```

The first deploy creates the database and the key-value store. The app shows errors until the migrations have run. Put your database ID in the `db:migrate:production` script in `apps/worker/package.json`, so you don't have to look it up again.

Open `https://debts.example.com/health` to check that it answers. Then add `https://debts.example.com/mcp` to your assistant and sign up with a passkey.

## 4. Optional

- **Google sign-in:** create an OAuth client in Google Cloud with the redirect address `https://debts.example.com/auth/google/callback`. Set `GOOGLE_CLIENT_ID` in the config and `GOOGLE_CLIENT_SECRET` in your secrets file, then deploy again with `--secrets-file`.
- **Abuse reports:** `/admin` answers 404 until you put it behind a Cloudflare Access application for `debts.example.com/admin`. Set `ACCESS_TEAM_DOMAIN` (`<your-team>.cloudflareaccess.com`) and `ACCESS_AUD` (the application's audience tag). Set the secret `OPERATOR_USER_ID` to your own user ID to be notified of new reports.

`apps/site` (the landing page) and `apps/uptime` (an outage alert) are for indebtio.com; your copy works without them.

## Updating

Pull the new version, then from `apps/worker` apply new migrations before you deploy:

```sh
pnpm install
pnpm db:migrate:production
pnpm exec cf deploy
```

A deploy without `--secrets-file` keeps the secrets you have.

## License

Indebtio is [AGPL-3.0](LICENSE). If you change it and let others use your copy, you must offer them your source code.
