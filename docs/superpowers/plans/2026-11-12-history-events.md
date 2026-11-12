# History Events (Integral `accountEvents`) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Store Integral's deposit/withdrawal events in a local table, show and export them on a new Customers → History Events page (UTC or AU time), keep them fresh (button, page-open staleness rule, 3 am backfill), refresh the affected accounts' balances when new events arrive, and use the events to settle deposits and withdrawals whose answer never arrived.

**Architecture:** A `history-events` NestJS module owns the table, the sync (one `accountEvents` call per customer ledger, paged, all currencies), the 3 am job and the REST endpoints. A thin `EventLookupModule` in the same folder exports `TransferEventLookup`, which crediting and withdrawal sending call (outside any DB transaction) when an outcome is unknown; it is separate so `StpModule`/`WithdrawalsModule` can import it while `HistoryEventsModule` imports `StpModule` (for `LedgerBalanceService`) without a cycle. `@stp/rooroo-ex-client` gains one read-only method, `accountEvents`, whose parsing/paging lives in its own file (`account-events.ts`). **The call is a reusable module of its own:** `modules/account-events/` (`AccountEventsModule` → `AccountEventsService.fetch(query)`, plus `utcDate`) is what the sync and the lookup inject, and what any later feature should inject; nothing outside it talks to `accountEvents` directly.

**Tech Stack:** NestJS 11, Kysely (`sql` tag), dbmate SQL migrations, `@nestjs/schedule`, Jest (`*.spec.ts` unit, `*.int-spec.ts` on `stp_db_test`), Vitest, React 19 + Vite + TanStack Query, `@stp/rooroo-ex-client`.

**Spec:** the user's request of 2026-11-12 (items 0–7) and their answers of the same day, restated in "Requirements" and "Confirmed decisions" below (no separate design doc). Integral parameters: `docs/AccountManagementAPI.md` (repo root) "Get deposit and withdrawal history", with the correction below.

## Global Constraints

- **Do not commit or push.** The user commits afterwards. Skip every commit step a template would have.
- **Testing is light.** Write every test named below, but run yourself only `pnpm typecheck`, `pnpm lint` and the migration commands in Task 1. Give the user the test commands (`pnpm --filter @stp/rooroo-ex-client test`, `pnpm --filter @stp/api test`, `pnpm test:int`, `pnpm --filter @stp/shared test`, `pnpm --filter @stp/console test`) and the manual console steps in Task 7; do not loop on test runs. No frontend component tests (one pure helper test is named in Task 7).
- Code and comments in English; console copy is bilingual `{ en, zh }` like `CustomersPage`'s `COPY`.
- Amounts and balances are **strings** end to end and never go through a JS `number` (Integral sends them as JSON numbers such as `500000.0`; the client must quote them before parsing).
- Integral `accountEvents` parameters: `providerOrg`, `cptyOrg`, `cptyLe` (= our `ledger_cpty_account`) required; **`currency` is optional — verified live on UAT 2026-11-12: without it the answer holds every currency (38 events for INTDIGI11/ROOROO/ROOROO), with it only that one** (the repo doc's "Required" is wrong); `fromDate`/`toDate` `yyyy-MM-dd` inclusive; `skipCount`; `limit` 1–1000 (default 100). Errors are HTTP 400 `{ "message": "<CODE>" }`; a 401 means the session is gone (`session.invalidate()`, as the other client methods do).
- An event is tied to this system **only through `externalTransactionId`**: equal to a deposit's `provider_txn_id` or a withdrawal's `external_transaction_id`. No other id (not `transactionId`, not `ticket`) is used to associate.
- Event `balance` is from the **broker's side** (a customer deposit shows as negative); `ledger_balance` is from the customer's side. **Never write an event's balance into `stp.ledger_balance`.** Balances are refreshed from Integral's balance endpoint instead (Task 3).
- Time: stored and transported as UTC instants. The user can view UTC or Australian time: `tz` is `'UTC'` or `'Australia/Sydney'` (AEST/AEDT; assumed for "AU"). Day filters are days **in the chosen `tz`**. The sync's own "today" and "today − 3" are UTC dates (`yyyy-MM-dd`). The cron fires at 03:00 server time (`@Cron('0 0 3 * * *')`).
- Never call Integral inside a DB transaction; never resend a transfer because of anything in this plan.
- Permission for every new endpoint: `CUSTOMER_VIEW` (no new permission, no seed change).
- Never print or log credentials, tokens or OTPs.

## Requirements (the user's numbering)

| # | Requirement | Where |
|---|---|---|
| 0 | `stp.history_event` table; extra columns `refreshed_at` and `source_stp` (true when `externalTransactionId` matches a transaction of this system) | Task 1, 3 |
| 1 | Customers → "History Events" page reading the local table | Task 4, 7 |
| 2 | Filters: cptyOrg, cptyLe (fuzzy text), currency (dropdown of distinct table values), fromDate, toDate (day) | Task 4, 7 |
| 3 | Top-right buttons: Update, Export CSV | Task 4, 7 |
| 4 | Update = all current customers' ledgers, `fromDate` = today, new rows inserted | Task 3, 4 |
| 5 | Daily 03:00 job fetching from today−3 days | Task 4 |
| 6 | Unknown transfer outcome: query events (ledger, currency, fromDate); found → confirmed; not found → no retry, hand to a person; returned events stored | Task 5, 6 |
| 7 | Page open/refresh refreshes only when the last successful sync (recorded in the sync-state table) is older than 60 minutes; no scheduler for this | Task 1, 3, 4, 7 |
| c | `stp.history_event_sync_state`: records each sync run so page opens do not call Integral needlessly | Task 1, 3 |
| a | New rows inserted → refresh the `ledger_balance` of the related accounts once | Task 3, 5, 6 |
| b | Times shown as UTC, with a UTC / AU switch | Task 4, 7 |

## Confirmed decisions (user, 2026-11-12) and my remaining assumptions

- Association is by `externalTransactionId` only, for deposits and withdrawals.
- `currency` is not required: the sync makes **one call per ledger** (all currencies); the unknown-outcome lookup still passes the transfer's currency, as requested.
- "All available RooRoo users" = the customers currently in this system (not CLOSED/DELETED, ledger complete). No customer sync first.
- **A sync-state table** (`stp.history_event_sync_state`, one row) records every sync run, so quiet days with no events do not cause a call on every page open. The 60-minute rule reads it: a page open syncs only when the last **successful** run is older than 60 minutes. (This replaces the earlier idea of reading `max(refreshed_at)`.)
- *Assumption:* a run counts as successful unless **every** ledger call failed (zero ledgers counts as successful). After a failed run the page does not retry for 5 minutes (`RETRY_AFTER_FAILURE_MS`), so an Integral outage is not hammered by every page open; the Update button always runs. The 03:00 job and the Update button record their runs in the same row.
- Event balances are not written to `ledger_balance`; instead, when a sync (or an unknown-outcome check) inserts new events, the balances of those ledgers are refreshed once (`LedgerBalanceService.refreshFor`).
- UTC/AU switch on the page. *Assumption:* AU = `Australia/Sydney`.
- *Assumption:* the operator's manual "Send again" on a Waiting Confirm deposit is unchanged; only the automatic paths (answer lost; attempt never finished) gain the events check.
- *Assumption:* the lookup window starts one day before the attempt's UTC date (clock/timezone margin).

## Review Focus

1. A `notes`/`ticket` value starting `=`, `+`, `-` or `@` must not become a formula in the CSV (Task 4: prefix with `'`).
2. An event amount such as `1e-7` or `500000.0` must neither lose precision nor be silently dropped (Task 2: plain decimals only; anything else fails the whole call with a reason).
3. An event found for an unknown transfer but with a different amount, currency or event type must **not** confirm it (Task 5/6: stays Waiting Confirm / NEEDS_REVIEW with the difference named).
4. The events query itself failing (HTTP error, no session, timeout) during unknown-outcome handling must leave the transfer waiting for a person, never DONE and never resent (Task 5/6).
5. Two people opening the page at once, or the page opening during the 03:00 run, must not produce parallel Integral sweeps or duplicate rows (Task 3: single-flight + upsert).

---

## File Structure

| File | Responsibility |
|---|---|
| `db/migrations/20261112000021_history_event.sql` | the event table and the sync-state table |
| `db/migrations/20261112000022_event_query_source.sql` | `rooroo_record` source `EVENT_QUERY` + `check_match` pairing |
| `packages/rooroo-ex-client/src/account-events.ts` | the `accountEvents` call: request, paging, decimal-safe parsing |
| `packages/rooroo-ex-client/src/client.ts`, `http-client.ts`, `mock-client.ts`, `index.ts` | interface, delegation, mock |
| `apps/api/src/modules/account-events/account-events.service.ts`, `account-events.module.ts` | the reusable Nest entry point to the call (`AccountEventsService.fetch`, `utcDate`) |
| `apps/api/src/modules/history-events/history-event.repository.ts` | upsert, list, currencies, sync targets, sync-state read/write (plain functions) |
| `.../history-event-sync.service.ts` | window refresh, if-stale, single-flight, balance refresh trigger |
| `.../transfer-event-lookup.service.ts`, `event-lookup.module.ts` | "is this transfer on Integral?" for crediting/withdrawals |
| `.../history-event.job.ts` | 03:00 backfill |
| `.../history-events.controller.ts`, `history-event-query.dto.ts`, `history-event-response.ts` | REST |
| `.../history-event-csv.ts`, `history-event-time.ts` | CSV text builder; `formatIsoInZone` |
| `.../history-events.module.ts` | wiring; imported by `app.module.ts` |
| `apps/api/src/modules/stp/ledger-balance.service.ts` | new `refreshFor(ledgers)` |
| `apps/api/src/modules/stp/crediting.service.ts`, `crediting.repository.ts`, `stp.module.ts` | unknown deposit → lookup |
| `apps/api/src/modules/withdrawals/withdrawal-sender.service.ts`, `withdrawal-settlement.ts`, `withdrawal.repository.ts`, `withdrawals.module.ts` | unknown withdrawal → lookup |
| `packages/shared/src/nav.ts`, `nav.test.ts` | nav item `history-events` |
| `apps/console/src/api/history-events.ts`, `lib/format-time.ts`, `pages/history-events/HistoryEventsPage.tsx`, `app/router.tsx` | the page |
| `docs/integrations/rooroo-ex.md`, `docs/openapi.{json,yaml}` | documentation |

---

### Task 1: `stp.history_event` and `stp.history_event_sync_state` tables

**Files:**
- Create: `db/migrations/20261112000021_history_event.sql`
- Modify (generated): `apps/api/src/common/db/types.ts` via `pnpm --filter @stp/api db:types`

**Interfaces:**
- Produces: tables `stp.history_event` and `stp.history_event_sync_state`, Kysely types `StpHistoryEvent` and `StpHistoryEventSyncState`, DB keys `"stp.history_event"` and `"stp.history_event_sync_state"`.

- [ ] **Step 1: Write the migration** (`-- migrate:up` / `-- migrate:down` with `DROP TABLE`), columns:
  `transaction_id text PRIMARY KEY` (Integral's `transactionId`, non-blank check) · `event_type text NOT NULL CHECK (event_type IN ('Deposit','Withdraw'))` · `external_transaction_id text` · `ticket text` · `notes text` · `integral_user text` (the event's `user`) · `created_date timestamptz NOT NULL` · `amount numeric(38,18) NOT NULL` (negative for a withdrawal, as Integral gives it) · `balance numeric(38,18) NOT NULL` (broker's side; comment says so) · `currency text NOT NULL` · `ledger_provider`, `ledger_cpty_org`, `ledger_cpty_account text NOT NULL` (the query's `providerOrg`/`cptyOrg`/`cptyLe`; the event body does not carry them) · `source_stp boolean NOT NULL` · `refreshed_at timestamptz NOT NULL`. Indexes: `(created_date DESC)`, `(ledger_cpty_org, ledger_cpty_account)`, `(currency)`, `(external_transaction_id)`. Header comment explains `source_stp` and `refreshed_at` (follow `20261013000007_ledger_balance.sql` style). Not append-only (current-state table; rows are re-stamped by refreshes).
  `stp.history_event_sync_state`, always exactly one row: `id smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1)` · `last_attempt_at timestamptz NOT NULL` · `last_success_at timestamptz` (null until a run succeeds) · `last_trigger text NOT NULL CHECK (last_trigger IN ('PAGE_OPEN','UPDATE_BUTTON','NIGHTLY'))` · `last_from_date date NOT NULL` · `last_ledgers integer NOT NULL` · `last_events integer NOT NULL` · `last_inserted integer NOT NULL` · `last_failures integer NOT NULL` · `last_error text` (first failure reason, null when none) · `updated_at timestamptz NOT NULL DEFAULT now()`. Header comment: "what the last run did; the page's 60-minute rule reads `last_success_at`". No seed row: the first run inserts it (`INSERT … ON CONFLICT (id) DO UPDATE`).
- [ ] **Step 2: Apply** `pnpm db:migrate` (applies to dev and test DB). Expected: `Applying: 20261112000021_history_event.sql` for both.
- [ ] **Step 3: Regenerate types** `pnpm --filter @stp/api db:types`; confirm `StpHistoryEvent`, `StpHistoryEventSyncState` and both keys exist.
- [ ] **Step 4: Check** both tables with the psql helper in `scripts/db.sh` (`\d stp.history_event`, `\d stp.history_event_sync_state`) list every column above.

---

### Task 2: RooRooEx client `accountEvents`

**Files:**
- Create: `packages/rooroo-ex-client/src/account-events.ts`
- Modify: `packages/rooroo-ex-client/src/client.ts`, `http-client.ts`, `mock-client.ts`, `index.ts`
- Test: `packages/rooroo-ex-client/src/client.test.ts`

**Interfaces:**
- Produces (in `client.ts`, exported from `index.ts`):
  ```ts
  export interface AccountEventsQuery { ledger: Ledger; currency?: string; fromDate?: string; toDate?: string } // yyyy-MM-dd
  export interface AccountEvent {
    eventType: 'Deposit' | 'Withdraw'; transactionId: string; ticket: string | null;
    externalTransactionId: string | null; notes: string | null; user: string | null;
    createdDate: Date; amount: string; balance: string; currency: string;
  }
  export type AccountEventsResult =
    | { ok: true; events: readonly AccountEvent[]; evidence: CallRecord }
    | { ok: false; reason: string };
  // RooRooExClient gains:
  accountEvents(query: AccountEventsQuery): Promise<AccountEventsResult>;
  ```
  `CallRecord.kind` widens to `'TRANSFER' | 'CONFIRM' | 'QUERY'`. `evidence` is the **last page's** call: the client does not know which event a caller cares about, so callers store that call as proof the query ran and find a given event in `events`.
- Consumes: existing `IntegralSession`, `call()`, `PATHS`.

- [ ] **Step 1: Write failing tests** in `client.test.ts` (injected `fetch`, as the existing tests do):
  - `accountEvents sends providerOrg, cptyOrg, cptyLe, fromDate and the Authorization header, and no currency when none is given` — asserts the request URL's query (no `currency` key) and header.
  - `accountEvents sends currency when given`.
  - `accountEvents keeps amounts as exact decimal strings` — body `{"events":[{… "amount": 500000.0, "balance": -500000.0 …}],"hasMore":false}` → `events[0].amount === '500000.0'`, `balance === '-500000.0'`.
  - `accountEvents follows hasMore until the last page` — first answer `hasMore:true,totalCount:3` with 2 events, second `hasMore:false` with 1; asserts the second request has `skipCount=2` and `events.length === 3`.
  - `accountEvents fails the whole call on an amount in exponent form` — body with `"amount": 1e-7` → `{ ok:false }`, reason mentions `amount`.
  - `accountEvents reports an HTTP 400 message` — `{"message":"INVALID_TRADING_PARTY"}` → `{ ok:false, reason: contains 'INVALID_TRADING_PARTY' }`.
  - `accountEvents invalidates the session on 401` and returns `ok:false`.
  - `accountEvents stops after 100 pages` (guard against a loop): `hasMore` always true → `ok:false`.
- [ ] **Step 2: Run** `pnpm --filter @stp/rooroo-ex-client test` — expected: these FAIL (method missing).
- [ ] **Step 3: Implement** the call in `account-events.ts` (one exported function taking the session, the HTTP options and the query, so `http-client.ts` stays small) and make `HttpRooRooExClient.accountEvents(query)` a one-line delegation to it. The function: path `/fxiapi/account/v1/accountEvents`, `limit=1000`, loop on `hasMore` with `skipCount += events.length`, hard cap 100 pages. Before `JSON.parse`, quote the values of `amount` and `balance` with a regex over the raw text so they stay exact; if any value is not `-?\d+(\.\d+)?` fail the call. This needs `call()` to accept an option (e.g. `quoteNumbers: readonly string[]`) applied to the text before parsing. Unreadable event objects (no `transactionId`, unknown `eventType`) fail the call rather than being skipped.
- [ ] **Step 4: Implement** `MockRooRooExClient.accountEvents` returning `{ ok: true, events: [], evidence }` with a synthetic `CallRecord` (kind `QUERY`, result SUCCESS); add an optional constructor-injected `events` list so Task 5/6 tests can make an event "exist".
- [ ] **Step 5: Run** `pnpm --filter @stp/rooroo-ex-client test` and `pnpm typecheck` — expected: PASS. Fix every other implementer of `RooRooExClient` the compiler reports.

---

### Task 3: Repository, sync service, balance refresh

**Files:**
- Create: `apps/api/src/modules/account-events/account-events.service.ts`, `account-events.module.ts`, `apps/api/src/modules/history-events/history-event.repository.ts`, `history-event-sync.service.ts`
- Modify: `apps/api/src/modules/stp/ledger-balance.service.ts`
- Test: `apps/api/src/modules/history-events/history-event.int-spec.ts`, `history-event-window.spec.ts`, extend `apps/api/src/modules/stp/ledger-balance.service.int-spec.ts` (create it if absent)

**Interfaces:**
- Consumes: `AccountEvent`, `RooRooExClient.accountEvents` (Task 2); `ROOROO_EX_CLIENT`; `DATABASE`; `storeRefreshedBalances` (existing).
- Produces:
  ```ts
  // repository (plain functions)
  upsertEvents(tx: Tx, ledger: Ledger, events: readonly AccountEvent[], refreshedAt: Date): Promise<{ inserted: number; touched: number }>;
  listSyncTargets(q: Queryable): Promise<readonly Ledger[]>;   // non-closed customers with a full ledger, distinct
  readSyncState(q: Queryable): Promise<SyncState | null>;
  recordSyncRun(tx: Tx, run: SyncRun): Promise<void>;          // upserts the single row; sets last_success_at only when run.success
  // SyncState = { lastAttemptAt: Date; lastSuccessAt: Date | null; lastTrigger: SyncTrigger; lastFromDate: string; lastLedgers: number; lastEvents: number; lastInserted: number; lastFailures: number; lastError: string | null }
  // SyncRun   = { at: Date; trigger: SyncTrigger; fromDate: string; ledgers: number; events: number; inserted: number; failures: number; error: string | null; success: boolean }
  // SyncTrigger = 'PAGE_OPEN' | 'UPDATE_BUTTON' | 'NIGHTLY'
  // ledger-balance.service.ts
  LedgerBalanceService.refreshFor(ledgers: readonly Ledger[]): Promise<BalanceRefreshSummary>;  // same as refreshAll but only these accounts
  // sync service
  interface HistorySyncSummary { ledgers: number; events: number; inserted: number;
    failures: readonly { cptyOrg: string; cptyAccount: string; reason: string }[];
    balanceRefresh: { ledgers: number; failures: number } }
  HistoryEventSyncService.refreshFrom(fromDate: string, trigger: SyncTrigger): Promise<HistorySyncSummary>;   // single-flight; records the run in the sync-state row
  HistoryEventSyncService.refreshIfStale(now?: Date): Promise<{ refreshed: boolean; lastRefreshedAt: Date | null; summary?: HistorySyncSummary }>;   // lastRefreshedAt = last_success_at
  // account-events.service.ts (the reusable entry point; `AccountEventsModule` imports `RooRooExModule` and exports it)
  AccountEventsService.fetch(query: AccountEventsQuery): Promise<AccountEventsResult>;   // delegates to the RooRooEx client, never throws
  export function utcDate(d: Date, minusDays?: number): string;   // 'yyyy-MM-dd'
  export const STALE_AFTER_MS: number;                            // 60 * 60 * 1000
  export const RETRY_AFTER_FAILURE_MS: number;                    // 5 * 60 * 1000
  ```

- [ ] **Step 1: Write failing tests.**
  - `account-events.service.spec.ts`: `fetch passes the query to the client unchanged and returns its answer`; `fetch turns a thrown client error into ok:false`; `utcDate(new Date('2026-11-12T23:59:59Z')) === '2026-11-12'`; `utcDate(new Date('2026-11-12T00:30:00Z'), 3) === '2026-11-09'`.
  - `history-event-window.spec.ts`: `STALE_AFTER_MS === 3_600_000`; `RETRY_AFTER_FAILURE_MS === 300_000`.
  - `history-event.int-spec.ts` (against `stp_db_test`, fixtures as other int-specs): `upsertEvents inserts new events and reports inserted vs touched`; `upsertEvents on the same events again inserts 0 and moves refreshed_at`; `source_stp is true when externalTransactionId equals a deposit's provider_txn_id`; `source_stp is true when it equals a withdrawal's external_transaction_id`; `source_stp is false when it matches neither, and when it is null`; `source_stp becomes true on a later refresh once the transaction exists`; `listSyncTargets skips CLOSED and DELETED customers and customers without a full ledger, and returns each ledger once`; `refreshIfStale refreshes when there is no sync-state row`; `refreshIfStale skips when last_success_at is 59 minutes old and refreshes at 61 minutes, even when the table has no events`; `refreshIfStale does not retry within 5 minutes of a failed run but does after 6` (client faked via the mock's injectable events; `now` injected); `a run in which every ledger failed does not move last_success_at but does move last_attempt_at and stores last_error`; `a run with zero ledgers counts as successful`; `refreshFrom records trigger, fromDate and the counts`; `two concurrent refreshFrom calls make one set of client calls` (count on the fake); `refreshFrom refreshes balances only for ledgers that got a new event`; `a failed balance refresh is counted and does not fail the sync`; `one ledger failing does not stop the others`.
  - `ledger-balance.service.int-spec.ts`: `refreshFor stores balances only for the named accounts under an organisation and ignores the others`.
- [ ] **Step 2: Run** `pnpm --filter @stp/api test` (unit) and `pnpm test:int -- history-event` / `-- ledger-balance` — expected: FAIL.
- [ ] **Step 3: Implement the repository.** `upsertEvents` is one `insert … on conflict (transaction_id) do update set refreshed_at = excluded.refreshed_at, source_stp = excluded.source_stp returning (xmax = 0) as inserted`; `source_stp` is computed in SQL: `exists (select 1 from stp.deposit_transaction d where d.provider_txn_id = e.external_transaction_id) or exists (select 1 from stp.withdrawal_transaction w where w.external_transaction_id = e.external_transaction_id)` (exact match; a null external id → false; the event type plays no part). Ledger columns come from the `ledger` argument.
- [ ] **Step 4: Implement `LedgerBalanceService.refreshFor`** by extracting the body of `run()` so that `refreshAll` passes `listRefreshTargets(db)` and `refreshFor` passes its argument; both keep one call per organisation and keep only the named accounts. `refreshFor` does not take the single-flight slot of `refreshAll`.
- [ ] **Step 5: Implement the sync service.** `refreshFrom(fromDate, trigger)`: `listSyncTargets`, then for each ledger sequentially `accountEvents.fetch({ ledger, fromDate })` (the `AccountEventsService`, no currency); a failed call goes into `failures` and the rest continue; each successful answer is upserted in its own `withTx`; ledgers with `inserted > 0` are collected and, after the loop, passed once to `LedgerBalanceService.refreshFor` (a throw or failure is counted in `balanceRefresh.failures`, never rethrown). One shared in-flight promise (pattern of `LedgerBalanceService.refreshAll`). At the end of every run `recordSyncRun` stores it (`success` = not every ledger failed). `refreshIfStale`: `readSyncState`; stale when there is no row, or `now - lastSuccessAt > STALE_AFTER_MS` (or `lastSuccessAt` is null) **and** `now - lastAttemptAt > RETRY_AFTER_FAILURE_MS`; stale → `refreshFrom(utcDate(now), 'PAGE_OPEN')`; otherwise `{ refreshed: false, lastRefreshedAt: lastSuccessAt }`.
- [ ] **Step 6: Run** the same test commands — expected: PASS.

---

### Task 4: Job, endpoints, module

**Files:**
- Create: `history-event.job.ts`, `history-events.controller.ts`, `history-event-query.dto.ts`, `history-event-response.ts`, `history-event-csv.ts`, `history-event-time.ts`, `history-events.module.ts`, `event-lookup.module.ts` (all under `apps/api/src/modules/history-events/`; `event-lookup.module.ts` is filled in Task 5)
- Modify: `apps/api/src/app.module.ts` (import `HistoryEventsModule`)
- Test: `history-event-time.spec.ts`, `history-event-csv.spec.ts`, `history-event.job.spec.ts`, `history-event-controller.int-spec.ts`

**Interfaces:**
- Consumes: `HistoryEventSyncService` (Task 3).
- Produces (repository, add here): `listEvents(q, filter: HistoryEventFilter, page: {limit:number; offset:number}): Promise<{ rows: HistoryEventRow[]; total: number }>`, `distinctCurrencies(q): Promise<string[]>`; `HistoryEventFilter = { cptyOrg?: string; cptyLe?: string; currency?: string; fromDate?: string; toDate?: string; tz: HistoryTz }`; `type HistoryTz = 'UTC' | 'Australia/Sydney'`; `formatIsoInZone(d: Date, tz: HistoryTz): string`; `buildCsv(rows: readonly HistoryEventRow[], tz: HistoryTz): string`.
- REST (all `CUSTOMER_VIEW`, `Cache-Control: no-store` on POSTs):
  - `GET /api/v1/history-events?cptyOrg&cptyLe&currency&fromDate&toDate&tz&limit&offset` → `{ events: HistoryEventResponse[], total: number, lastRefreshedAt: string | null }` (`lastRefreshedAt` = the sync-state row's `last_success_at`; timestamps are UTC ISO strings; the console converts); `limit` 1–100, default 50; `tz` default `UTC`, any other value than the two → 400.
  - `GET /api/v1/history-events/currencies` → `{ currencies: string[] }`.
  - `POST /api/v1/history-events/refresh` → runs `refreshFrom(utcDate(now), 'UPDATE_BUTTON')`; `{ refreshed: true, summary }`; `502 HISTORY_REFRESH_FAILED` only when every ledger call failed (as `refresh-balances`).
  - `POST /api/v1/history-events/refresh-if-stale` → `{ refreshed: boolean, lastRefreshedAt, summary? }`.
  - `GET /api/v1/history-events/export` (same filters incl. `tz`, no paging) → `text/csv; charset=utf-8`, `Content-Disposition: attachment; filename="history-events-<yyyy-MM-dd>.csv"`; `422 EXPORT_TOO_LARGE` above 50 000 rows. Time columns are written with `formatIsoInZone` and the header names the zone (`Created (UTC)` / `Created (Australia/Sydney)`).
- Filter semantics: `cptyOrg`/`cptyLe` are case-insensitive "contains" with `%`, `_` and `\` escaped; `currency` exact; `fromDate`/`toDate` are inclusive **days in `tz`** on `created_date` (`created_date >= (fromDate::timestamp AT TIME ZONE tz)` and `< ((toDate + 1)::timestamp AT TIME ZONE tz)`); `toDate < fromDate` → 400; dates must match `yyyy-MM-dd` (400 otherwise).
- `HistoryEventResponse` fields (camelCase): `transactionId, eventType, externalTransactionId, ticket, notes, user, createdDate, amount, balance, currency, cptyOrg, cptyLe, sourceStp, refreshedAt` (`amount`/`balance` strings).

- [ ] **Step 1: Write failing tests.**
  - `history-event-time.spec.ts`: `formatIsoInZone(2026-07-20T05:51:53Z, 'UTC') === '2026-07-20T05:51:53Z'`; `(…, 'Australia/Sydney') === '2026-07-20T15:51:53+10:00'`; `(2026-12-01T00:00:00Z, 'Australia/Sydney') === '2026-12-01T11:00:00+11:00'`.
  - `history-event-csv.spec.ts`: `buildCsv writes a header and one line per row`; `buildCsv quotes commas, quotes and newlines`; `buildCsv prefixes a leading = + - @ with an apostrophe`; `buildCsv keeps amount as the stored string`; `buildCsv writes times in the chosen zone and names it in the header`.
  - `history-event-controller.int-spec.ts`: `list filters cptyOrg by contains, ignoring case, and treats % literally`; `list filters by currency and an inclusive day range`; `list with tz Australia/Sydney reads fromDate as Sydney midnight` (event at `2026-11-11T20:00:00Z` is included for `fromDate=2026-11-12&tz=Australia/Sydney` and excluded for `tz=UTC`); `list rejects toDate before fromDate, a bad date and an unknown tz with 400`; `currencies are distinct and sorted`; `refresh-if-stale does nothing when fresh`; `export returns the same filtered rows as CSV`; `endpoints answer 401 without a session and 403 without CUSTOMER_VIEW`.
  - `history-event.job.spec.ts`: `run calls refreshFrom with today minus 3 days and trigger NIGHTLY`; `run does nothing when the match engine is disabled`; `run swallows a failure`.
- [ ] **Step 2: Run** `pnpm --filter @stp/api test` and `pnpm test:int -- history-event` — expected: FAIL.
- [ ] **Step 3: Implement** time helper (`Intl.DateTimeFormat` with `formatToParts` and `timeZoneName: 'longOffset'`), repository list/currency functions, `buildCsv`, DTOs (`class-validator`, like `ListCustomersQuery`), response class, controller (Swagger decorators and `@ApiErrors({...SIGNED_IN_ERRORS, …})` as `customers.controller.ts`), `HistoryEventsModule` (imports `AccountEventsModule`, `StpModule`, `EventLookupModule`; provides sync service, job, controller).
- [ ] **Step 4: Implement `HistoryEventJob`**: `@Cron('0 0 3 * * *', { name: 'history-events-backfill' })`, returns early unless `config.matchEngineEnabled` (like `WithdrawalJob`), `running` guard, calls `sync.refreshFrom(utcDate(new Date(), 3), 'NIGHTLY')`, never rethrows (log the error).
- [ ] **Step 5: Run** the tests, then `pnpm typecheck`, `pnpm lint`, and `bash scripts/openapi.sh` (regenerates `docs/openapi.json` and `.yaml`) — expected: PASS; `bash scripts/openapi.sh --check` exits 0.

---

### Task 5: Unknown deposit outcome → events check

**Files:**
- Create: `apps/api/src/modules/history-events/transfer-event-lookup.service.ts`, `db/migrations/20261112000022_event_query_source.sql`
- (The lookup injects `AccountEventsService`, not the client; `EventLookupModule` imports `AccountEventsModule`.)
- Modify: `apps/api/src/modules/history-events/event-lookup.module.ts` (imports `AccountEventsModule`; provides and exports `TransferEventLookup`), `apps/api/src/modules/stp/crediting.service.ts`, `crediting.repository.ts`, `stp.module.ts` (import `EventLookupModule`)
- Test: `transfer-event-lookup.spec.ts`, extend `crediting.service.int-spec.ts`

**Interfaces:**
- Consumes: `accountEvents` (Task 2), `upsertEvents` (Task 3), `LedgerBalanceService.refreshFor` (Task 3, already in `StpModule`).
- Produces:
  ```ts
  export type EventLookup =
    | { kind: 'FOUND'; event: AccountEvent; evidence: CallRecord }
    | { kind: 'ABSENT'; evidence: CallRecord }
    | { kind: 'UNAVAILABLE'; reason: string };
  TransferEventLookup.find(input: { ledger: Ledger; currency: string; externalTransactionId: string; attemptedAt: Date }): Promise<EventLookup>;
  ```
  `find` queries with `fromDate = utcDate(attemptedAt, 1)` and the transfer's `currency`, stores every returned event via `upsertEvents` (own `withTx`; a storage failure is logged and does not change the result), and matches on `externalTransactionId` **only** (exact). It does not judge event type, amount or currency: the caller compares them with what it sent, because "found but different" must be reported, not hidden as "absent". It does not touch balances (callers do, see Step 5).
- Migration adds `stp.dict_rooroo_source` row `EVENT_QUERY` ("Events query": the history events answer for an external transaction id) and re-creates `stp.check_match()` exactly as in `20261014000010_customer_located_by_ledger.sql` plus `OR (r.source = 'EVENT_QUERY' AND c.call_type <> 'QUERY_DEPOSIT')`. `-- migrate:down` removes the row and restores the previous function. Update the TypeScript source union in `crediting.repository.ts` (`insertRooRooRecord`) and `insertCallLog` so `CallRecord.kind === 'QUERY'` maps to `call_type = 'QUERY_DEPOSIT'`.

- [ ] **Step 1: Write failing tests.**
  - `transfer-event-lookup.spec.ts` (fake client): `FOUND when an event has the external id`; `ABSENT when no event has it`; `FOUND returns an event of the other type too (the caller judges it)`; `UNAVAILABLE carries the client's reason`; `queries from one day before the attempt with the given currency`; `stores the returned events`.
  - `crediting.service.int-spec.ts` additions (mock client with injected events): `an UNKNOWN credit whose event exists becomes DONE with a rooroo_record from source EVENT_QUERY, the event's transactionId as rooroo_deposit_id, a QUERY_DEPOSIT call-log row, and ledger_balance is refreshed via accountBalances not written from the event`; `an UNKNOWN credit with no event goes to Waiting Confirm (ROOROO_DEPOSIT_FAILED) and the note says Integral's events were checked and none carries the external id`; `an UNKNOWN credit whose event has a different amount, currency or type stays in Waiting Confirm and the note names the difference`; `an UNKNOWN credit whose events query fails stays in Waiting Confirm and the note says the check failed`; `none of these sends a second deposit`; `sweepStuck on an ABANDONED or UNKNOWN deposit performs the same check`.
- [ ] **Step 2: Run** `pnpm --filter @stp/api test` and `pnpm test:int -- crediting` — expected: new tests FAIL.
- [ ] **Step 3: Write and apply the migration**, `pnpm db:migrate`, `pnpm --filter @stp/api db:types`.
- [ ] **Step 4: Implement `TransferEventLookup`** (per Interfaces) and `EventLookupModule`.
- [ ] **Step 5: Change `CreditingService.creditOne`.** After `client.deposit` returns `UNKNOWN`, call `lookup.find({ …, attemptedAt: <first call's calledAt, else now> })` **before** opening the settle transaction. `FOUND` and the event agrees (`eventType === 'Deposit'`, currency equals the sent currency, `amount` equals the sent amount, compared as decimals) → log the answer, insert the `QUERY_DEPOSIT` call (`evidence`), then the same record/match/DONE path as `CONFIRMED` with source `EVENT_QUERY` and `rooRooDepositId = event.transactionId`; skip the `ledger_balance` upsert. After that transaction commits, best-effort `ledgerBalance.refreshFor([ledger])` (catch and log; never fails the credit). `FOUND` but different, `ABSENT`, or `UNAVAILABLE` → the existing UNKNOWN branch with a note stating which of those it was and the external id. The outcome counter for a found credit is `done`.
- [ ] **Step 6: Change `sweepStuck`.** It currently decides inside a transaction holding row locks; Integral must not be called there. Split it: (a) a transaction that selects the stuck rows and returns them, with `claimedAt` added to `StuckDeposit` in `lockStuckDeposits`'s result and no state change for kinds `UNKNOWN` and `ABANDONED` that have an `externalTransactionId`; (b) per row, `lookup.find(...)` outside any transaction (`attemptedAt = claimedAt`); (c) per row, a new transaction that re-locks the deposit (`FOR UPDATE`, must still be `PROCESSING`), then settles as in Step 5 or parks it as today. Kind `CREDITED` (answer said OK, no id) is unchanged. Rows without an external id keep today's note.
- [ ] **Step 7: Run** the same commands, then `pnpm typecheck` — expected: PASS.

---

### Task 6: Unknown withdrawal outcome → events check

**Files:**
- Modify: `apps/api/src/modules/withdrawals/withdrawal-sender.service.ts`, `withdrawal-settlement.ts`, `withdrawal.repository.ts` (`lockStuck` returns what the lookup needs), `withdrawals.module.ts` (import `EventLookupModule`; import `StpModule` too if it does not already, for `LedgerBalanceService`)
- Test: extend `withdrawal-settlement.spec.ts`, `apps/api/test/withdrawal-sending.int-spec.ts`

**Interfaces:**
- Consumes: `TransferEventLookup`, `EventLookup` (Task 5), `LedgerBalanceService.refreshFor`.
- Produces: `settlementFromLookup(lookup: EventLookup, order: { currency: string; amount: string; externalTransactionId: string }): Settlement` in `withdrawal-settlement.ts` — `FOUND` with `eventType === 'Withdraw'`, currency equal to the order's and `amount` equal to `-order.amount` → `{ status: 'DONE', roorooTransactionId: event.transactionId, balanceAfter: null, availableAfter: null }`; `FOUND` but different → `NEEDS_REVIEW` naming the difference; `ABSENT`/`UNAVAILABLE` → `NEEDS_REVIEW` with the text of Task 5 Step 5, adapted to "debited".

- [ ] **Step 1: Write failing tests.** `withdrawal-settlement.spec.ts`: `settlementFromLookup returns DONE with the event's transactionId for a matching Withdraw event`; `... compares the event amount as the negative of the order amount`; `... NEEDS_REVIEW when the amount, currency or type differs`; `... NEEDS_REVIEW when ABSENT`; `... NEEDS_REVIEW when UNAVAILABLE`. `withdrawal-sending.int-spec.ts`: `an UNKNOWN debit whose event exists is DONE and writes no ledger_balance row from the event`; `an UNKNOWN debit with no event is NEEDS_REVIEW and is not sent again`; `a swept stuck order is checked the same way`.
- [ ] **Step 2: Run** `pnpm --filter @stp/api test` and `pnpm test:int -- withdrawal` — expected: new tests FAIL.
- [ ] **Step 3: Implement `settlementFromLookup`** (pure).
- [ ] **Step 4: Change `WithdrawalSenderService.sendOne`:** when `result.outcome === 'UNKNOWN'`, `lookup.find({ ledger: item.ledger, currency: item.currency, externalTransactionId: item.externalTransactionId, attemptedAt: <first call calledAt, else now> })` after the calls are stored and before `settle`; use `settlementFromLookup`. The `DONE` branch in `settle` already skips `ledger_balance` when no balance is given — keep it that way. Audit event `WITHDRAWAL_DONE` detail gains `via: 'EVENT_QUERY'`. After a DONE through the lookup commits, best-effort `ledgerBalance.refreshFor([item.ledger])`.
- [ ] **Step 5: Change `sweepStuck`** like Task 5 Step 6 (select → lookup outside any transaction → settle in a transaction that still requires `PROCESSING`, using `settleProcessing`). `lockStuck` must return `withdrawalId, ledger, currency, amount, externalTransactionId, attempt`.
- [ ] **Step 6: Run** the same commands and `pnpm typecheck` — expected: PASS.

---

### Task 7: Console page, navigation, router

**Files:**
- Modify: `packages/shared/src/nav.ts`, `packages/shared/src/nav.test.ts`, `apps/console/src/app/router.tsx`
- Create: `apps/console/src/api/history-events.ts`, `apps/console/src/lib/format-time.ts`, `apps/console/src/lib/format-time.test.ts`, `apps/console/src/pages/history-events/HistoryEventsPage.tsx`

**Interfaces:**
- Consumes: the REST endpoints of Task 4.
- Produces: nav item `{ id: 'history-events', route: '/customers/history-events', title: b('History Events', '历史事件'), icon: 'list', scope: 'cur', inSprint: true, roles: ALL, perm: b('View: all roles', '查看：所有角色'), purpose: b('Deposits and withdrawals recorded on Integral for our customers\' accounts.', 'Integral 上记录的我方客户账户入金与出金事件。'), parts: [] }` appended to the `cus` group after `whitelist`; `PAGES['history-events'] = <HistoryEventsPage />`.
- `lib/format-time.ts`: `export type DisplayTz = 'UTC' | 'Australia/Sydney'; export function formatTime(iso: string, tz: DisplayTz): string` → `'2026-07-20 15:51:53 AEST'` / `'2026-07-20 05:51:53 UTC'` (via `Intl.DateTimeFormat` with `timeZoneName: 'short'`).
- API module exports: `listHistoryEvents(query)`, `listHistoryCurrencies()`, `refreshHistoryEvents()`, `refreshHistoryEventsIfStale()`, `exportHistoryEventsCsv(query)` (fetches with the session cookie, then saves the blob via a temporary `<a download>`); `query` includes `tz`.

- [ ] **Step 1: Update `nav.test.ts`** first: `NAV_ITEMS` length 27, `inSprint` count 13, 14 placeholders, the sorted inSprint id list gains `'history-events'`, and a test `places History Events after Whitelist in Customers`. Run `pnpm --filter @stp/shared test` — expected: FAIL, then PASS after the nav item is added.
- [ ] **Step 2: Write `format-time.test.ts`:** `formatTime('2026-07-20T05:51:53Z','UTC') === '2026-07-20 05:51:53 UTC'`; `formatTime('2026-07-20T05:51:53Z','Australia/Sydney') === '2026-07-20 15:51:53 AEST'`; `formatTime('2026-12-01T00:00:00Z','Australia/Sydney') === '2026-12-01 11:00:00 AEDT'`. Implement `format-time.ts`.
- [ ] **Step 3: Implement `api/history-events.ts`** (use `api` and `qs` from `./http`; types local to this file; amounts are strings).
- [ ] **Step 4: Implement `HistoryEventsPage`** following `CustomersPage` (`PageHead`, `DataTable`, `Pager`, `usePaging`, `useT`, `COPY` with `{ en, zh }`): a **UTC | AU** segmented switch near the page head (default UTC, remembered with `safe-storage`); filter row — two text inputs (cptyOrg, cptyLe, applied after a short debounce), a currency `<select>` filled from `listHistoryCurrencies()` with an "All" option, two `<input type="date">` (day precision, labelled "(UTC)" or "(AU)" per the switch); header actions right: **Update** (`refreshHistoryEvents`, disabled while running, then a notice with the summary counts and any per-ledger failures) and **Export CSV** (`exportHistoryEventsCsv` with the current filters and `tz`). Table columns: Transaction ID, Type, Customer org, Legal entity, Currency, Amount, Balance, External transaction ID, Ticket, Notes, User, Created, Source (badge "STP" / "External" from `sourceStp`), Refreshed; the two time columns are rendered with `formatTime` and their headers show the zone. A line under the header shows "Last refreshed: <time in the chosen zone>". On mount, call `refreshHistoryEventsIfStale()` once without blocking the first list load; when it answers `refreshed: true`, invalidate the list and currency queries. Changing a filter or the zone resets paging (`usePaging(resetKey)` with `tz` in the key).
- [ ] **Step 5: Register the page** in `router.tsx`'s `PAGES`.
- [ ] **Step 6: Run** `pnpm typecheck` and `pnpm lint`. Do not run console tests beyond the one helper test.
- [ ] **Step 7: Give the user these manual steps** (do not run them): (1) restart the API (`scripts/dev-api.sh`) and console; (2) sign in, open Customers → History Events; the list loads at once and, if the table is empty or stale, a refresh runs in the background and the rows appear; (3) type part of a cptyOrg in lowercase — rows narrow; type `%` — nothing matches unless a name contains it; (4) pick a currency, set From/To; (5) flip UTC ↔ AU: the Created/Refreshed columns shift by 10 or 11 hours and the same date filter selects a different set around midnight; (6) click Update and read the summary; (7) click Export CSV and open the file: header names the zone, amounts unchanged, a note starting `=` shows as text; (8) reopen the page within 60 minutes — no new Integral calls (check the API log) and "Last refreshed" does not change, even if Integral has no events today; check `select * from stp.history_event_sync_state` shows trigger, counts and times; (9) confirm a Deposit entered through this system shows "STP" and one made directly on Integral shows "External"; (10) after an Update that inserted rows, the Customers page balances for those accounts show a fresh "as of".

---

### Task 8: Documentation

**Files:**
- Modify: `docs/integrations/rooroo-ex.md`

- [ ] **Step 1: Update** §5 "Endpoints used" with `GET /fxiapi/account/v1/accountEvents` (parameters, **`currency` optional**, paging, the broker-side `balance` sign, the 400 messages), §8's outcome table and §9 "Waiting Confirm after a RooRoo failure" (unknown outcomes are now checked against the events before a person is involved; found → DONE via `EVENT_QUERY`/`QUERY_DEPOSIT`; not found or check failed → Waiting Confirm / NEEDS_REVIEW, never resent), and §10 "Not built yet" (remove statements that no longer hold about `accountEvents`; keep "operator Send again is unchanged"). Add a short "History events" subsection: table, `source_stp` rule (external id only), the 60-minute page rule, the 03:00 job (today − 3 days), balance refresh after new rows, UTC/AU display.
- [ ] **Step 2: Verify** `bash scripts/openapi.sh --check` exits 0 (regenerated in Task 4).

---

## Self-review

- **Spec coverage:** 0 → Tasks 1, 3; 1–3 → Tasks 4, 7; 4 → Tasks 3, 4; 5 → Task 4 Step 4; 6 → Tasks 5, 6; 7 → Tasks 3, 4, 7; a → Tasks 3, 5, 6; b → Tasks 4, 7. Every requirement has a task.
- **Type consistency:** `AccountEvent`, `AccountEventsResult`, `CallRecord.kind 'QUERY'` (Task 2) are the types used by `upsertEvents` (Task 3), `TransferEventLookup`/`EventLookup` (Task 5) and `settlementFromLookup` (Task 6); `HistoryTz`/`DisplayTz` are the same two literals on the API and console sides; `HistoryEventFilter`/`HistoryEventRow` (Task 4) are used by the controller, CSV builder and tests only.
- **Module graph:** `HistoryEventsModule → StpModule`, `HistoryEventsModule → AccountEventsModule`, `StpModule → EventLookupModule → AccountEventsModule → RooRooExModule`, `WithdrawalsModule → EventLookupModule`; nothing imports `HistoryEventsModule` except `AppModule`, so there is no cycle.
- **Proportion:** bodies appear only where the signature and tests leave a real choice (the `xmax = 0` upsert, the sweep split, the quote-numbers parsing).

## Deviations during execution (2026-11-12)

- **Three migrations, not two.** `20261112000021_history_event.sql` (both tables), `20261112000022_deposit_provider_txn_index.sql` (an index on `deposit_transaction.provider_txn_id`, which the `source_stp` lookup needs; the existing unique index leads with `channel_code`), `20261112000023_event_query_source.sql` (`EVENT_QUERY`).
- **`account-events.test.ts`** holds the client's `accountEvents` tests (a new file, not `client.test.ts`); `transfer-event-lookup.int-spec.ts` is an integration spec (the lookup stores events), not a unit spec.
- **No "403 without `CUSTOMER_VIEW`" test:** every role holds that permission, so no test user lacks it.
- **Event lookup uses the deposit's `provider_txn_id` for the sweep**, because an attempt that never finished logged nothing to take the id from.
- **`FakeRooRoo`** (test fixture) gained `events` and `accountEvents`; every other implementer of `RooRooExClient` gained `accountEvents`.
- Shared test helper `apps/api/test/must.ts` replaces non-null assertions (lint forbids them).
- `CreditingService` and `WithdrawalSenderService` take `TransferEventLookup` and `LedgerBalanceService` as constructor parameters (value imports: `import type` hides them from Nest's injector).

## Changes after the first delivery (2026-11-12, in order)

What was asked for after the eight tasks were done, and what was built. Where this section and the tasks above disagree, this section is what the code does.

**Backend**

1. **First full read per account (`stp.history_event_backfill`, migration `20261112000024`).** The first version asked every account for events "from today", so a customer's history never arrived (ROOROO had 38 events on Integral and 2 stored). Now an account that has never been read is asked for everything, once; the table records which accounts have had it (all or nothing: the events and the row are written in one transaction, after every page was read). A failed full read leaves a row with `error`, is retried by the next sync run, and does not make the page-open check call Integral each time (that check counts only accounts with **no row at all**). A success overwrites the row; a later failure never undoes a success. `HistorySyncSummary` gained `backfilled`. Verified on UAT: ROOROO 38 events, 6 of 9 accounts read, the 3 demo customers refused with `INVALID_ORGANIZATION`.
2. **Full update.** `POST /history-events/refresh` takes `{ "full": true }` (DTO `RefreshHistoryEventsBody`; other fields or a non-boolean are 400): every account is read from the beginning again. `refreshFrom(fromDate, trigger, { full })`; a caller that needs more than the running sync covers (an earlier start, or full when the running one is not) gets its own run afterwards, while an ordinary caller shares a running full one. No schema change; the trigger stays `UPDATE_BUTTON`.
3. **Search filters.** `currency` takes several values, comma-separated (`ETH,USD`, up to 50, `IN (…)`); new `provider` (exact), `exact` (`cptyOrg` and `cptyLe` compared exactly instead of "contains"), and `externalTransactionId` (contains, case-insensitive, `%`/`_` literal). The export takes all of them.
4. **Index** `ix_txn_provider_txn_id` (migration `20261112000022`) for the `source_stp` lookup; **`EVENT_QUERY`** source and `check_match` (migration `20261112000023`).
5. **Partial failures are not errors.** One account failing never stops the next; the Update endpoint answers 200 with the failures listed, and 502 only when every account failed. (Investigated when "Update reports an error": the three demo customers `111/11` and `WCDEMO…` do not exist on Integral. Nothing was changed in the logic; the failures are shown in a card.)

**Console**

6. **Navigation and link.** History Events sits in Customers after Whitelist, with a clock icon (`IconKey` `clock`). In a customer's balance table the currency code is a link to the page with `provider`, `cptyOrg`, `cptyLe`, `currency` and `exact=true`, so only that account's events in that asset show.
7. **Multi-select currency** (`components/MultiSelect`), replacing the single select.
8. **Apply / Clear all.** The fields edit a draft; nothing is searched until Apply or Enter. Applying the same conditions again re-reads the list. Clear all empties every condition (including an exact account from a link) and re-reads the stored list and currencies, without asking Integral. Update-mode and time zone are not conditions.
9. **The address follows the applied conditions** (`replace`): reloading shows the same search, Clear all empties the address. Names: `cptyOrg, cptyLe, externalTransactionId, provider, exact, currency, fromDate, toDate`.
10. **Update split button** (`components/SplitButton`): the button does an ordinary update; the arrow opens a menu "Update" / "Full update" and choosing one runs it at once. (A first version used a separate dropdown beside the button; replaced at the user's request.)
11. **Time zone.** A bordered `TZ [UTC] [AU]` switch beside Export CSV. UTC / `Australia/Sydney`; it is a display setting, remembered in `localStorage` (`stp.history-events.tz`), and also decides what "a day" means in the date filters and how the CSV writes times.
12. **Notices as side cards** (`components/SideNotice`, `SideNoticeStack`): every result, error and progress message on the page is a card sliding in at the top right, stacked, fading out after 3 seconds unless the mouse is on it or focus is in it; progress cards stay until the work ends; errors have a red border, partial failures an orange one. The "end date before start date" notice and the list-load failure (with Retry) stay inline, because each describes a state that has to stay visible.
13. **Layout.** The table shows eight columns (Transaction ID, Type, Customer org, Legal entity, Currency, Amount, User, Source); a click on a row opens a drawer with all 14 items. The search area is two rows: organisation, legal entity, external transaction id, currency; then from, to, Apply, Clear all, and the "N shown · Last refreshed" note, right-aligned (it shortens with an ellipsis instead of wrapping, so the area stays two rows).

**Documentation updated for all of the above:** `docs/integrations/rooroo-ex.md` ("History events"), `docs/CONSOLE_CONTROLS_API_DB.md` (§0.3 route, §7.1 link, new §8G page, new §9.5–9.7 background flows, §11 index), `docs/DATABASE_SCHEMA_FOR_ER.md` (three new tables, `EVENT_QUERY`), `docs/PROJECT_OVERVIEW.md` (tables, migrations 21–24, §5.12, API list, pages, notes), `docs/FRONTEND_API_DB_MAPPING.md` (§8B), `docs/openapi.json` / `.yaml` (regenerated).

**Not verified by running:** the last styling changes (cards, two-row search area, TZ switch border, split button) were not looked at in a browser, and the last edit (TZ switch border) was not type-checked or tested, at the user's request.
