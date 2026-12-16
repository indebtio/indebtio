# Contributing to Indebtio

Thanks for helping. Indebtio is free and open source under the AGPL-3.0.

## Developer Certificate of Origin

Every commit must be signed off, which certifies the [Developer Certificate of Origin](https://developercertificate.org/): that you wrote the change or otherwise have the right to submit it under the project's license.

```sh
git commit -s -m "Your message"
```

This adds a `Signed-off-by: Your Name <you@example.com>` line. A check on every pull request rejects commits without it. To fix older commits on your branch: `git rebase --signoff main`. There is no CLA.

## Getting set up

```sh
pnpm setup
pnpm dev
```

Before opening a pull request, run:

```sh
pnpm check   # types, lint, formatting
pnpm test
```

## Guidelines

- **Free to run.** Don't add features that cost money per user or per message (SMS, paid email, server-side AI). See the principles in the README.
- **Fair to debtors.** Debtors never signed up. Store as little about them as possible and keep their page calm and neutral.
- **Tests run in the real Workers runtime** (`@cloudflare/vitest-plugin`). Add tests next to the feature you change.
- **Database changes** are new files in `apps/worker/migrations/` (`pnpm --filter @indebtio/worker db:migration <name>`). Never edit a migration that has been merged.

## Country packs

Country rules (for example, limitation periods) can be contributed by pull request. Cite the legal sources for every value. New packs are marked "community, unverified" until a lawyer or a second reviewer from that country checks them.

## Security

Don't open public issues for vulnerabilities. See [SECURITY.md](SECURITY.md).
