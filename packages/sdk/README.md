# @indebtio/sdk

TypeScript client and command line for [Indebtio](https://indebtio.com), a free, open-source tracker for money between people. Make an API key on [indebt.io/account](https://indebt.io/account).

```ts
import { Indebtio } from "@indebtio/sdk";

const indebtio = new Indebtio({ apiKey: process.env.INDEBTIO_API_KEY! });
const { debts } = await indebtio.listDebts();
await indebtio.recordPayment({ debtId: debts[0].id, amount: "50", requestId: "bank-123" });
```

```sh
npm install -g @indebtio/sdk
export INDEBTIO_API_KEY=indebtio_…
indebtio debts list
indebtio debts add Tom 200 EUR --note "Concert tickets"
indebtio --help
```

Pass the same `requestId` when you retry a call, and nothing is recorded twice. The full reference is at [indebtio.com/docs](https://indebtio.com/docs).

`src/generated.ts` is made from `openapi.json` with `pnpm generate`.

This package is MIT licensed. The Indebtio app itself is AGPL-3.0.
