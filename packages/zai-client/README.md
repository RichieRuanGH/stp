# @stp/zai-client

Client for the Zai (Assembly Payments) API. Self-contained: Node's `fetch` and `crypto` only. It reads no
environment, and knows nothing of NestJS, a database or the rest of this repository, so it can be
copied out and reused.

## Use

```ts
import { createZaiClient, zaiConfigFromEnv } from '@stp/zai-client';

const zai = createZaiClient(zaiConfigFromEnv(process.env)); // ZAI_CLIENT_ID, ZAI_CLIENT_SECRET, ZAI_SCOPE, ...
const { wallet_accounts } = await zai.walletAccounts.show(id);
const va = await zai.virtualAccounts.create(wallet_accounts.id, { account_name: 'Acme Pty Ltd' });
const payer = await zai.transactions.supplementaryData(transactionId); // debtor_name, debtor_bsb, ...
```

Webhooks: `verifyZaiWebhook({ secrets, header, rawBody, receivedAt, toleranceSeconds })` checks the
`Webhooks-signature` header against the raw body and the signed timestamp.

## What is in it

| Group             | Host            | Calls                                                                         |
| ----------------- | --------------- | ----------------------------------------------------------------------------- |
| `users`           | core            | create, show, update, list, walletAccounts, verifyIdentityPrelive             |
| `walletAccounts`  | core            | show, user, nppDetails                                                        |
| `virtualAccounts` | platform        | create, listForWallet, show, close, registerPayId, showPayId, deregisterPayId |
| `transactions`    | core / platform | show, list, supplementaryData (the payer of a pay-in)                         |
| `bankAccounts`    | core            | create, show, redact, forUser                                                 |
| `items`           | core            | show, refund                                                                  |
| `webhooks`        | platform        | setSecretKey, list, create, update, upsert                                    |

Hosts: `core` is the core API (`coreApiUrl`); `platform` is the newer API (`platformApiUrl`: virtual
accounts, PayIDs, supplementary data, webhooks). `ZAI_PRELIVE_URLS` holds the sandbox addresses.
Production addresses are never defaulted: pass them in `ZaiConfig`.

## Behaviour

- One OAuth2 token is cached and shared; concurrent callers wait on one request. A 401 refreshes it and
  retries the call once. Nothing else is retried: a POST that timed out may have been applied.
- Errors: `ZaiApiError` (non-2xx, carries Zai's `errors`), `ZaiNetworkError` (no answer),
  `ZaiAuthError` (credentials refused). None contains a credential, token or request body.
- Responses keep Zai's shape, including the core API's envelope (`{ users: {...} }`).

## Not in Zai's API (checked 2026-10)

No endpoint rejects, filters or returns a deposit by who sent it, and none refunds a virtual-account or
PayID deposit that has no item. Sender checks are done by the caller, from `supplementaryData`.

## Extracting it

Copy this folder. Its only workspace-specific files are `tsconfig*.json` (extend a base config of your
own) and `vitest.config.ts`. Run `pnpm test` and `pnpm build`.
