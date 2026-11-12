# RooRooEx (Integral) integration

> Written 2026-10-09 from the Postman collection "Rooroo-Integral UAT AutoCredit"; **revised
> 2026-10-13** from the collection with saved responses
> (`docs/Rooroo-Integral UAT AutoCredit.postman_collection_with_response.json`). The responses
> are real UAT answers, so most of what was assumed is now known; what is still assumed is marked
> **(assumed)**. Nothing has been run by this code against UAT yet: that needs credentials.
> Credentials appear nowhere in this file, by rule (developer guide §8). The UAT base URL is
> `https://uat.fxinside.net/fxi`.

## 1. What RooRooEx is, as an API

RooRooEx runs on **Integral (FX Inside)**. Our side is the _provider_ (broker) organisation; each
of our customers is credited on a **ledger** identified by three values:

| Integral term              | Our field                      | Meaning                                   |
| -------------------------- | ------------------------------ | ----------------------------------------- |
| `provider` / `providerOrg` | `customer.ledger_provider`     | The broker organisation                   |
| `cptyOrg`                  | `customer.ledger_cpty_org`     | The customer organisation (e.g. `ROOROO`) |
| `cptyAccount` / `cptyLe`   | `customer.ledger_cpty_account` | The legal entity that holds the balance   |

**A customer here is one legal entity, located by these three fields together.** `customer_id` is the only
key; the three are unique together (`ux_customer_ledger`) and there is no longer a combined
`rooroo_user_id` string (migration `20261014000010_customer_located_by_ledger.sql`).

- **provider** is us: the organisation that provides the exchange service. The same for every customer,
  and the organisation the broker user signs in to, so the console pre-fills it.
- **cptyOrg** is the customer's organisation. One organisation can have several legal entities; each legal
  entity is a separate customer here, and they share a `cptyOrg`.
- **cptyAccount** is the legal entity: the finest level, holding the balances in different assets. Every
  credit and debit must name it.

A customer created before the account existed has none of the three: it can be seen, not credited, and
the match engine sends its deposits to Waiting Confirm. Its account cannot change once a deposit has been
matched to it (`trg_customer_ledger_frozen`), and a credit stores the account it was booked on.

**Signs differ by endpoint.** `GET /fxiapi/account/v1/counterparties/balances` is the broker's
view: negative means the broker owes the customer (the customer holds funds), positive means the
customer is overdrawn. The `v1/…Balances` endpoints return strings with thousands separators
(`"304,646.38"`) and, per the collection's notes, can read with the opposite sign. We use neither:
a balance cannot show which transfer moved it, and a transfer's own answer carries the new balance
from the customer's side (positive = what the customer holds).

## 2. Environments

| Environment | Base URL                       | Access                                                              |
| ----------- | ------------------------------ | ------------------------------------------------------------------- |
| UAT         | `https://uat.fxinside.net/fxi` | Broker test user; the provider organisation is set in configuration |
| Production  | not yet known                  | —                                                                   |

Rate limits: not documented. **Open question 4.**

## 3. Authentication

Two calls, both without a session. **Both answer HTTP 200 with a `status` field**, as every
Integral call does:

1. `POST /admin/sso/login/token/mfa` with `{ user, pass, org }` →
   `{ status: "OK", errorCode: "INFO_2FA_CODE_REQUIRED", verificationToken, expiryTime, serverUTCTime }`.
   An `errorCode` starting `INFO_` is information, not a failure.
2. `POST /admin/sso/verify/token/MFAToken` with `{ org, user, otp, verificationToken }` →
   `{ status: "OK", errorCode: null, … }` and the session token in the **`Authorization`**
   response header (the collection's script also accepts `SSO_TOKEN`).

The token is sent as the raw `Authorization` header value (no `Bearer`). It is a JWT that lives
**10 hours** (`expiryTime − serverUTCTime` = 36 000 000 ms in the sample); the client refreshes it
5 minutes before `exp`, and only one sign-in runs at a time (`packages/rooroo-ex-client/src/auth.ts`).
When sign-in fails, the message carries Integral's `status` and `errorCode` (codes, never the
credentials or the OTP), so a failure can be told from another.

## 4. OTP

Six-digit **TOTP** from the broker user's authenticator app (decided 2026-10-09: the seed is
available). It is needed at sign-in **and in every deposit and withdrawal body**. The client
computes it from the base32 seed (entered on the console's RooRooEx page, stored encrypted) and never uses the same
30-second step twice, so a transfer right after a sign-in waits for the next step.

Evidence that a code is single-use: in the collection, replaying a deposit or withdrawal with the
same body (same OTP, same external transaction id) is answered
`ERROR · Account.ValidationError.Invalid.User.Credentials`. That could equally be the repeated id,
so the cause is **(inferred)**; either way, a repeat after an unknown outcome is not a safe probe.

## 5. Endpoints used

All paths under the base URL. Only `deposit` and `withdraw` are exposed by the client; the rest
are internal to it.

| Use               | Call                                     | Notes                                                                                                                                                           |
| ----------------- | ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Transaction id    | `GET /fxiapi/account/getNewExternalTxId` | Only for the console's "generate ID" button (and as a fallback when a transfer names no id). A numeric id; plain text per Integral's notes, JSON per the script |
| **Credit (上分)** | `POST /fxiapi/account/depositAmount`     | Body and answers below                                                                                                                                          |
| **Debit (下分)**  | `POST /fxiapi/account/withdrawAmount`    | Same body, same answers                                                                                                                                         |

Also used, read-only: `GET /fxiapi/account/v1/accountEvents` (deposit and withdrawal history; see
"History events" in §8). It is reached through `AccountEventsService` in the API.

Not used: the balance endpoints (see §1), the LP contra balance (no permission), own balances
(customer-facing), the old all-currencies endpoint (retired), and the balance subscription (the
delivery channel is undocumented).

Transfer body (example values are fake):

```json
{
  "provider": "BROKER1",
  "cptyOrg": "ROOROO",
  "cptyAccount": "ROOROO",
  "ccy": "ETH",
  "amount": "1.33",
  "pword": "<the login password>",
  "otp": "<TOTP>",
  "notes": "STP deposit OPS-1",
  "ticket": "STP-<last 8 of our txn_id>",
  "externalTransactionId": "<the deposit's own transaction number>"
}
```

**`pword` is the plain login password.** The first collection sent an MD5 of it; the revised one
sends the password itself (`{{pass}}`, where it used `{{passMD5}}`), and the saved success is for
that request. We follow the revised collection. **(inferred — if the first real call answers
`Invalid.User.Credentials`, this is the first thing to check; mind that repeated bad credentials
may lock the broker user.)** The password is sent over HTTPS only and is never written to the call
log. It is plain on the wire, as Integral's API requires, but **never plain at rest on our side**:
see "The connection page" below.

### The answers

Integral reports **every** outcome with HTTP 200 and a `status`. The `errorCode` field is present
on success too, as `null` — its presence means nothing.

Success (saved UAT response):

```json
{
  "status": "OK",
  "errorCode": null,
  "responseTuples": null,
  "ccy": "ETH",
  "balance": "115.87111111",
  "available": "115.87111111",
  "transactionId": "3544734005"
}
```

Refusal (saved UAT response):

```json
{
  "status": "ERROR",
  "errorCode": "Account.ValidationError.Invalid.User.Credentials",
  "responseTuples": null,
  "ccy": null,
  "balance": null,
  "available": null,
  "transactionId": null
}
```

- `transactionId` is Integral's own id for the transfer, and **the key a credit is known by on our
  side** (`rooroo_record.rooroo_deposit_id`). The `externalTransactionId` is ours to choose and has
  no relation to it, so the two are never compared. We do not call Integral again to check a
  credit: the answer is the confirmation.
- The answer does **not** echo the amount or the `ticket`. The amount cannot be checked against
  the answer; only the currency can (`ccy`).
- `balance`/`available` are the ledger's new balance as strings, from the customer's side. They
  **replace the balance held locally** for that ledger and currency (`stp.ledger_balance`, below).
  Other transfers in between make a before/after check unreliable, so it is not used to verify the
  amount.

## 6. Mapping: our fields → Integral

| Ours                                       | Integral                             | How                                                                                                                                                                                                                                                           |
| ------------------------------------------ | ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| the matched customer's account             | `provider`, `cptyOrg`, `cptyAccount` | `customer.ledger_provider`, `ledger_cpty_org`, `ledger_cpty_account` of the deposit's `customer_id`                                                                                                                                                           |
| `deposit_transaction.currency`             | `ccy`                                | `ROOROO_EX_CURRENCY_MAP` (config). Unmapped → not credited, Waiting Confirm                                                                                                                                                                                   |
| `deposit_transaction.amount`               | `amount`                             | Decimal string, trailing zeros trimmed. Never a float                                                                                                                                                                                                         |
| `txn_id`                                   | `ticket`                             | `STP-` + its last 8 letters/digits (`integralTicket`). A label only: Integral refused the full UUID (`Account.ValidationError.Invalid.TicketId`, 2026-10-14)                                                                                                  |
| `provider_txn_id` (the transaction number) | `externalTransactionId`              | **The deposit's own transaction number**, as entered. Letters, digits, `_` `.` `-`, up to 64 (`EXTERNAL_TRANSACTION_ID`), checked at entry and again before sending. Recorded before sending (audit `ROOROO_CALLED`) and as `rooroo_call_log.idempotency_key` |
| `provider_txn_id`                          | `notes`                              | `STP deposit <provider_txn_id>`                                                                                                                                                                                                                               |
| (answer) `transactionId`                   | `rooroo_record.rooroo_deposit_id`    | Integral's own id for the credit: the key (unique); `confirm_ref` stays empty, as there is no confirm call                                                                                                                                                    |
| (answer) `ccy`                             | (call log, `ledger_balance`)         | Kept as Integral gave it; NOT compared with the deposit's currency (that check was dropped 2026-10-15). `rooroo_record.currency`/`amount` hold what was sent and accepted                                                                                     |

## 7. The four questions (developer guide §8.6)

1. **Is "update balance" an add or a set?** An add: `depositAmount` / `withdrawAmount` move an
   amount, and the answer's `balance` is the result. **(known from the sample)**
2. **Does it accept our reference and reject duplicates?** Our reference goes in `ticket`.
   Duplicates: **yes** — a repeated `externalTransactionId` is refused with `Account.ValidationError.Duplicate.External.TransactionId` (from the Balance Ops system's client). So a lost answer can later be settled by sending the same id again; that is not done automatically yet.
   collection says any well-formed string is accepted as the id (its withdraw sample uses
   `SelfDefnedID`), so we could derive the id from `txn_id`; we do not, until that is known.
3. **Can we look a credit up by our reference?** Yes, since 2026-11-12: `accountEvents` works for the
   broker user, and an event carries the `externalTransactionId` we sent. It is not needed to confirm
   a credit (the answer to the credit is the confirmation); it settles an **unknown** outcome (§8,
   "History events").
4. **What does a timeout mean?** **Unknown** — open question 3. Treated as "may have been
   applied": the deposit goes to Waiting Confirm with the external transaction id, and is never
   resent.

## 8. How crediting uses this (summary)

`CreditingService` (`apps/api/src/modules/stp/crediting.service.ts`) runs after each match run.
The client reads the answer (`packages/rooroo-ex-client/src/http-client.ts`, `readTransferAnswer`):

| Integral's answer                                                  | Client outcome        | Logged call | Deposit becomes                                         | Resent later?                                                                                      |
| ------------------------------------------------------------------ | --------------------- | ----------- | ------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `OK` with `transactionId` and `ccy`, same currency                 | `CONFIRMED`           | SUCCESS     | DONE (`rooroo_record` + `deposit_match` MATCHED)        | —                                                                                                  |
| `OK`, different `ccy`                                              | `CONFIRMED`           | SUCCESS     | DONE (the currency Integral booked is not compared)     | —                                                                                                  |
| `OK` without `transactionId` or `ccy`                              | `APPLIED_UNCONFIRMED` | SUCCESS     | Waiting Confirm · ROOROO_DEPOSIT_FAILED (kind CREDITED) | No; confirm it with Integral's id (cannot be marked failed)                                        |
| `ERROR` with `Account.ValidationError.*`                           | `REJECTED`            | FATAL       | Waiting Confirm · ROOROO_DEPOSIT_FAILED                 | Yes, by the operator's Retry: nothing moved                                                        |
| `ERROR` with any other code, 5xx, no answer, or an answer not JSON | `UNKNOWN`             | RETRYABLE   | Integral's events are read for the external id: found and agreeing → DONE (source `EVENT_QUERY`); otherwise Waiting Confirm · ROOROO_DEPOSIT_FAILED | **Never** automatically; the operator confirms it from Integral, or sends again (same external id) |
| HTTP 4xx                                                           | `REJECTED`            | FATAL       | Waiting Confirm · ROOROO_DEPOSIT_FAILED                 | Yes, by the operator's Retry                                                                       |
| sign-in or transaction id failed (nothing sent)                    | `NOT_SENT`            | FATAL       | Waiting Confirm · ROOROO_DEPOSIT_FAILED                 | Yes, by the operator's Retry                                                                       |

A confirmed credit is recorded as one `CREATE_DEPOSIT` call and a `rooroo_record` with source
`TRANSFER_RESPONSE` pointing at it (migration `20261013000006_rooroo_transfer_response.sql`: the
v0.7 design assumed a second "confirm" call, which Integral does not have; `stp.check_match` now
accepts exactly that pairing). A separate `CONFIRM_DEPOSIT` call is still accepted, should one
ever be added.

### The local balance

`stp.ledger_balance` (migrations `20261013000007_ledger_balance.sql`, `20261014000011_ledger_balance_refresh.sql`)
holds one row per account (provider, cptyOrg, cptyAccount) and currency: the `balance` and `available`
Integral last reported, `as_of` (when it said so) and `source`. There are two ways it is refreshed:

1. **From a transfer's answer.** Each confirmed credit (`source = DEPOSIT`) replaces the row with the
   `balance` / `available` in the answer and names the `rooroo_record` it came from. A debit will do the
   same (`WITHDRAWAL`): the withdrawal flow (`modules/withdrawals/`) writes the balance from a confirmed
   debit's answer, with no `rooroo_record` (a debit has none; the table's check allows it).
2. **From a refresh** (`source = REFRESH`). The Customers page's "Refresh balances" button calls
   `POST /api/v1/customers/refresh-balances`, which asks Integral `GET /fxiapi/account/v1/cptyOrgAccountCcyBalances`
   (`providerOrg`, `cptyOrg`; read-only) once per customer organisation, and keeps only the accounts we hold.
   A refresh belongs to no transfer, so it has no `rooroo_record` (`source_record_id` is null).

   It is not "Get All Customers Balance" (`counterparties/balances`): that one sums per organisation, has no
   legal entity (`customerAccount: null`) and is signed from the broker's side (a customer's deposit is
   negative), so it cannot say which of our accounts holds what. `allCptyOrgAccountCcyBalances` is marked as no
   longer used in the collection. The per-organisation answer is
   `{status, ccyBalances: [{provider, cptyOrg, cptyAccount, balances: [{currency, balance, holds, available}]}]}`
   with figures as text (`"304,646.38"`, commas dropped on reading), from the customer's side, as in a transfer answer.

A newer figure replaces an older one; an older one arriving late (a refresh read before a credit and written
after it) does not. The currency is Integral's own code. It is Integral's figure at that moment, not something we
compute, and other activity on the ledger changes it between our calls.

### The external transaction id and the ticket

- **`externalTransactionId`** is Integral's unique reference for a movement. For a deposit credit it is
  **the deposit's own transaction number** (`provider_txn_id`): for a manual entry, what the operator typed
  or generated. Nothing is asked of Integral for it unless a transfer names none (then
  `getNewExternalTxId` is used). Because it is fixed per deposit, sending it twice is safe by construction:
  Integral refuses a repeat with `Account.ValidationError.Duplicate.External.TransactionId` (known from the
  Balance Ops system, which keys on the Fireblocks id) instead of booking it twice.
- A duplicate-id answer is **not** treated as "nothing moved": it may be this very credit, booked before an
  answer was lost, or the id may belong to another movement. It is an unknown outcome — never resent, an
  operator checks Integral for that id.
- The id must be something Integral can be given as it is, so manual entry only accepts transaction numbers of
  letters, digits, `_` `.` `-`, up to 64 (console and API). A deposit whose number does not fit (a future
  webhook channel's) is not sent: `NOT_SENT`, Waiting Confirm, with the reason.
- **`ticket`** is a label for a person reading Integral's history: `STP-` and the last 8 letters/digits of
  our `txn_id`. To find the deposit from a ticket, match the end of its `txn_id`.
- The console's **Generate ID** button beside the transaction number offers two ways: ask Integral
  (`POST /api/v1/rooroo-ex/external-transaction-id`, which calls `getNewExternalTxId`; it signs in first if there
  is no token) or a random `RooRoo_STP_` + 12 hex digits made in the browser. Typing one by hand is always
  possible. A clash is refused by the duplicate rule and another is generated.

### History events

`GET /fxiapi/account/v1/accountEvents` returns the Deposit and Withdraw events Integral holds for one
legal entity. `providerOrg`, `cptyOrg` and `cptyLe` are required; **`currency` is optional** (left out,
every currency is returned: verified on UAT 2026-11-12, although the API guide says it is required);
`fromDate` / `toDate` are `yyyy-MM-dd`, inclusive; `skipCount` and `limit` (1 to 1000) page. The
answer is `{ events, skipCount, limit, totalCount, hasMore }`. Amounts are JSON numbers, so the client
quotes `amount` and `balance` in the raw text before parsing and refuses anything that is not a plain
decimal. An event's **`balance` is from the broker's side** (a customer deposit makes it more negative),
the opposite of every other balance here, so it is never copied into `stp.ledger_balance`.

- **Where it lives.** `stp.history_event`, one row per Integral `transactionId`, with the account it
  was read for, `refreshed_at` and `source_stp`; and `stp.history_event_sync_state`, the single row
  that records the last sync. Console: Customers → History Events (read from the table, filters,
  Update, Export CSV, a UTC / AU switch).
- **`source_stp`.** True when the event's `externalTransactionId` equals a deposit's `provider_txn_id`
  or a withdrawal's `external_transaction_id`. Only that id takes part: not the event type, not the
  `transactionId`, not the `ticket`. Recomputed each time the event is read again.
- **The first read of an account is the whole history.** A normal sync asks from a date on, so an
  account that has never been read (a new customer, or the table just created) is asked for
  everything, once, and `stp.history_event_backfill` records that (all or nothing: stored with the
  note in one transaction, after every page was read). An account whose full read fails keeps a row
  with the error, is read in full again by the next sync run, and does not make the page-open check
  call Integral each time. Opening the page also syncs when an account has never been tried.
- **When it is read.** (1) The Update button: every customer account, from today (UTC). A dropdown beside
  it chooses _Full update_ instead (`POST /history-events/refresh` with `{ "full": true }`): every
  account is read from the very beginning again, which can take a while. (2) Opening the
  page: only if the last _successful_ sync is over 60 minutes old (read from the sync-state row, so a
  quiet day does not cause a call per page open); after a failed sync, not again for 5 minutes. (3) A
  job at 03:00 server time, from three days ago. One call per account, all currencies; one sync at a
  time.
- **Console and endpoints.** The page filters by organisation and legal entity (contains, ignoring
  case; exactly equal with `exact=true`, which a link from a customer's balance uses together with
  `provider`), external transaction id (contains), one or more currencies (`currency=ETH,USD`) and a
  day range counted in the chosen time zone (`UTC` or `Australia/Sydney`); nothing is searched until
  Apply or Enter, and the applied conditions are kept in the address. Times are stored in UTC and
  shown in either zone. The CSV export takes the same filters. Page, controls and field mapping:
  `docs/CONSOLE_CONTROLS_API_DB.md` §8G and §9.5–9.7, `docs/FRONTEND_API_DB_MAPPING.md` §8B.
- **Balances.** An account that got events not seen before has its balances refreshed once from
  Integral's balance endpoint (`LedgerBalanceService.refreshFor`).
- **Unknown outcomes.** When a deposit's or withdrawal's answer never arrived, or its attempt never
  finished, `TransferEventLookup` reads the account's events for that currency from the day before the
  attempt and looks for the transfer's external transaction id. Found, and a Deposit / Withdraw in the
  currency and for the amount that were sent (a withdrawal's event amount is negative): the transfer is
  proved. A deposit becomes DONE with a `rooroo_record` of source `EVENT_QUERY` pointing at a
  `QUERY_DEPOSIT` call; a withdrawal becomes DONE with the event's id. Found but different, not found,
  or the events could not be read: Waiting Confirm (deposit) or NEEDS_REVIEW (withdrawal) with a note
  saying which. **Nothing is ever resent.** Every event read is stored on the way. No Integral call is
  made inside a database transaction.

### The session token

Signing in is two calls and spends one OTP code; the token it returns lives hours (10 on UAT).
The token is therefore **kept, sealed, in `stp.rooroo_session`** (migration
`20261013000009_rooroo_session.sql`) and reused until five minutes before it expires, across
restarts and instances, so only a new day or new credentials cost a code.

- Sealed with `SECRET_BOX_KEY` (AES-256-GCM) like the password and the seed; never returned by any
  API, never logged, never audited.
- Tied to the credentials it was obtained with (`connection_version`: a hash of the address,
  organisation, user and the dates the password and seed last changed). Changing any of them
  discards it; switching the connection on or off does not.
- Fails soft: a token that cannot be read, opened or written costs one more sign-in, and never
  stops a credit. A 401 from Integral discards it.

### Proving the connection

Administration → RooRooEx connection → **Test sign-in** (`POST /api/v1/rooroo-ex/connection/test-login`,
`CHANNEL_MANAGE`), or `node dist/main.js --check-rooroo-login` (with `MATCH_ENGINE_ENABLED=false`).
It signs in for real with what is **saved** — user and password, then the OTP from the saved seed —
and answers whether it worked, when the new session expires, and on failure Integral's `status` and
`errorCode`. It never returns the token, password or a code. It moves no money, works whatever the
server mode and whether or not the connection is switched on, replaces the stored token on success,
spends one OTP step, and is audited (`ROOROO_CALLED`, purpose "connection check"). A wrong password
counts as a failed login at Integral, so it runs on request only, never on a schedule.

Checked 2026-10-14 against UAT with the connection saved on the page: signed in (user
`BrokerUser1`, organisation `INTDIGI11`), a 10-hour token, stored sealed.

### The connection page

The account Integral signs in with is **not** in the environment. It is entered on the console
(Administration → RooRooEx connection, permission `CHANNEL_MANAGE`) and kept in
`stp.rooroo_connection` (migration `20261013000008_rooroo_connection.sql`), one row.

| What to provide    | Notes                                                                               |
| ------------------ | ----------------------------------------------------------------------------------- |
| Base URL           | `https://uat.fxinside.net/fxi` for UAT. https only, no trailing slash               |
| Login organisation | The organisation the broker user signs in to (for example `INTDIGI11`)              |
| Username           | The broker user                                                                     |
| Password           | The broker user's login password. Stored encrypted; shown only while typed          |
| Authenticator seed | The base32 key shown when the authenticator app was set up. Stored encrypted; same  |
| Enabled            | Off by default. While off, or before the first save, crediting stops before sending |

How the two secrets are kept:

- Sealed with AES-256-GCM (`v1:<nonce>:<tag>:<data>`, the format the Balance Ops system also uses)
  using `SECRET_BOX_KEY` from the environment, before they reach the database. The database holds
  only sealed text, and has no key.
- **Never returned.** The API says only whether each is set and when it last changed. The page
  shows "Set · last changed …" and offers Change; an input exists only while a new value is typed,
  with a toggle to check what was typed, and is emptied on cancel and on save.
- Never in the audit log, the call log or any log: audit events carry "set" flags and dates, and a
  `SECRET_ROTATED` event names which one changed. A change with no audit event is refused by the
  database.
- Opened only to sign in to Integral, at the moment of a transfer. If the key is missing or has
  changed, the stored values cannot be opened and credits stop as "not sent" until they are
  entered again.

Environment: `ROOROO_EX_MODE` (`mock` by default; `http` uses the saved connection and needs
`SECRET_BOX_KEY`, made with `pnpm secret:key`), `ROOROO_EX_TIMEOUT_MS`, `ROOROO_EX_CURRENCY_MAP`,
`ROOROO_EX_MOCK_SCENARIO` (`success`, `reject`, `unknown`, `unconfirmed`, `mismatch`,
`not-sent`; they produce Integral-shaped answers). In `mock` mode the saved connection is not used.

## 9. Open questions for Integral

Answered by the saved responses: what a transfer returns on success and refusal (§5); that
`pword` is the plain password (inferred); that `externalTransactionId` may be our own value; that
`accountEvents` is not needed to confirm a credit (but it settles an unknown one, §8).

1. Is the OTP single-use? (Inferred yes: §4.) May two calls share one 30-second window?
2. ~~Is `externalTransactionId` enforced unique?~~ Answered: yes, with the error above. Still open: may the same id be resent by us safely after an unknown outcome (we expect so: either it books, or it is refused as a duplicate)?
   a repeat is a safe way to settle an unknown outcome.
3. After a timeout or a 5xx on `depositAmount`, can the transfer have been applied? And which
   `errorCode`s other than `Account.ValidationError.*` can `status: "ERROR"` carry — are any of
   them raised after a balance has moved?
4. Rate limits, and the production base URL.
5. Is `pword` really the plain password, or is the sample's `{{pass}}` a typo for the MD5 variable
   (`{{passMD5}}`)? **(Confirm on the first call.)**
6. ~~Can the broker user be granted `accountEvents`?~~ Answered: yes (2026-11-12); `currency` is
   optional there, although the API guide says it is required.

## 10. Not built yet

- The withdrawal (下分) flow is built (2026-11-05): `docs/PROJECT_OVERVIEW.md` §5.11 and the design in
  `docs/superpowers/specs/2026-11-05-withdrawal-manual-entry-design.md`. It has its own tables, because
  `stp.rooroo_call_log` and `stp.rooroo_record` point at deposits. An outcome that is not a known refusal
  is `NEEDS_REVIEW` and is never resent; a person checks Integral and resolves it in the console. Not
  built: the external payout of the money (how it reaches the customer's bank or chain address).
- The operator actions on a stuck credit: confirm an unconfirmed one, and safely retry or settle
  an unknown one (Waiting Confirm "manual confirm").
- A contract test against the sandbox: needs credentials.
- Amount verification. Integral does not echo the amount, so a wrong amount booked by Integral
  would not be seen. Decided 2026-10-13: not handled for now; the local balance is simply updated
  from the `balance` and `available` in each answer. (A found event does carry an `amount`, which an
  unknown-outcome check compares; a normal answer is still not verified.) A reconciliation against
  the stored history events would close this.
- A "test connection" button on the RooRooEx page. It would sign in for real and so spend an OTP
  step; left out until the requirements are settled.

## 9. Waiting Confirm after a RooRoo failure (2026-10-15)

`ROOROO_CONFIRM_FAILED` and `CONFIRM_MISMATCH` no longer exist: there is no confirm call, and
Integral echoes no amount to compare. Everything that went wrong with a credit is
`ROOROO_DEPOSIT_FAILED`, and the console reads what Integral left behind to offer the right choices
(`GET /deposits/:txnId/resolution`, `failure.kind`):

| kind        | What happened                                           | Choices                                                      |
| ----------- | ------------------------------------------------------- | ------------------------------------------------------------ |
| `NOT_READY` | nothing sent: no account / no currency map / bad amount | correct it (customer's account, asset, amount), then Retry   |
| `NOT_SENT`  | sign-in or connection failed                            | Retry                                                        |
| `REFUSED`   | Integral answered an error (`errorCode`)                | correct what it names, then Retry                            |
| `UNKNOWN`   | no usable answer; may have been credited                | confirm from Integral's transaction id (DONE), or send again |
| `CREDITED`  | accepted, but no transaction id came back               | confirm from Integral's transaction id; never send again     |

_Send again_ reuses the external transaction id (the deposit's own number). If the first attempt
did go through, Integral refuses the repeat as `Duplicate.External.TransactionId`, so it cannot be
credited twice; that answer is itself an "unknown", pointing the operator at Integral.
_Confirm_ writes a `QUERY_DEPOSIT` call-log row (the operator's own check, as evidence), a
`rooroo_record` with source `MANUAL_QUERY`, and a MANUAL `deposit_match` in the operator's name.
The operator's _Send again_ and _Confirm_ are unchanged. What is automatic is the look-up of an
unknown outcome in Integral's events (§8, "History events"): it runs when the answer is lost, and
when a deposit that was left unknown or unfinished comes back through the sweep.
