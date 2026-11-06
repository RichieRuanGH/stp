# Withdrawal Manual Entry and Transactions Navigation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An operator enters a withdrawal by hand; the system debits the customer on RooRooEx (`withdrawAmount`), after a live balance refresh, a reservation-aware amount check and a per-customer entry lock; the console gets a "Transactions" navigation group holding the deposit and withdrawal pages.

**Architecture:** A new `withdrawals` NestJS module with its own tables (`stp.withdrawal_*`), mirroring the deposit crediting flow (claim, call outside any transaction, log, settle) without sharing its files or tables. Entry is a session: select customer, take an entry lock, refresh RooRooEx balance, compute reserved and withdrawable, then submit under that lock. The console adds pages under `pages/withdrawals/`; the deposit pages are not edited.

**Tech Stack:** NestJS 11, Kysely + `pg`, dbmate SQL migrations, Jest (unit `*.spec.ts`, integration `*.int-spec.ts` on `stp_db_test`), React 19 + Vite, Vitest, `@stp/rooroo-ex-client` (`withdraw`, `accountBalances`, `mock-client`), `@stp/shared`.

**Spec:** `docs/superpowers/specs/2026-11-05-withdrawal-manual-entry-design.md` (section numbers below refer to it)

## Global Constraints

- **Do not commit or push.** The user commits afterwards. Skip every commit step a template would have.
- **Testing is light.** Write every test named below, but run only `pnpm typecheck` and `pnpm lint`-style static checks yourself, plus the two database commands in Task 1. Give the user the test commands in Task 13; do not loop on test runs. Frontend: write the tests, hand over the manual steps.
- Code, comments and commit-style text in English; user-facing console copy is bilingual (`{ en, zh }`) like `ManualEntryPage`'s `COPY`. Match the surrounding comment density.
- Amounts are **strings** end to end and never go through a JS `number`; compare and subtract with scaled `BigInt` (18 decimal places, `numeric(38,18)`) or in SQL.
- The currency of a withdrawal is a **RooRooEx currency code taken from the refreshed balances**; do not apply `config.roorooEx.currencyMap` (that maps deposit currencies).
- External transaction id: `EXTERNAL_TRANSACTION_ID` from `@stp/rooroo-ex-client`, unique case-insensitively among withdrawals, and also not equal (case-insensitively) to any `stp.deposit_transaction.provider_txn_id`.
- `Idempotency-Key` header is **required** on `POST /api/v1/withdrawals/manual` (400 if missing); `X-Entry-Session` header carries the session token.
- Lock timing: lease 2 minutes, page renews every 30 seconds, hard cap 10 minutes from acquisition.
- Statuses: `PENDING`, `PROCESSING`, `DONE`, `FAILED`, `NEEDS_REVIEW`. Reserving statuses: `PENDING`, `PROCESSING`, `NEEDS_REVIEW`, plus `PENDING` `WITHDRAWAL_ENTRY` approval requests.
- Error codes: 409 `CUSTOMER_LOCKED`, 409 `ENTRY_LOCK_LOST`, 503 `BALANCE_UNAVAILABLE`, 422 `INSUFFICIENT_AVAILABLE_BALANCE`, 409 `DUPLICATE_TRANSACTION_ID`, 409 `ALREADY_RESOLVED`, 400 `REASON_REQUIRED`.
- Permissions: `WITHDRAWAL_ENTRY` (enter, take over, unlock), `WITHDRAWAL_APPROVE`, `WITHDRAWAL_RESOLVE`; all three granted to roles ADMIN and OPERATOR. Listing and detail need only a signed-in session.
- Routes: `/deposits/manual`, `/deposits`, `/deposits/waiting` unchanged; new `/withdrawals/manual` and `/withdrawals`. Remove the `wd-queue` item.
- Never print or log credentials, tokens or OTPs.

## Review Focus

- Amount exactly equal to the withdrawable amount passes; one unit of the 18th decimal over it is refused (no float rounding). Owner: Task 3.
- A request repeated with the same `Idempotency-Key` after the first succeeded (its lock is already deleted) returns the first result, not `ENTRY_LOCK_LOST`; the idempotency lookup comes before the lock check. Owner: Task 6.
- RooRooEx confirms the debit but booked a different currency than requested: the order becomes `NEEDS_REVIEW`, never `DONE`. Owner: Task 3 (mapping) and Task 7.
- Double-click: two simultaneous submits with the same token and key yield exactly one withdrawal and one RooRooEx call. Owner: Task 6.
- A take-over that races the holder's submit: either the holder's submit commits first (and the taker's reserved figure includes it) or the take-over commits first (and the holder gets `ENTRY_LOCK_LOST`); never both succeed. Owner: Task 4.

---

## File Structure

Created (API, all under `apps/api/src/modules/withdrawals/` unless noted):

| File                                                                                | Responsibility                                             |
| ----------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| `db/migrations/20261105000020_withdrawal.sql`                                       | All schema changes (spec §5)                               |
| `withdrawal.constants.ts`                                                           | Lock timings, status groups                                |
| `withdrawal-amounts.ts`                                                             | Pure decimal-string arithmetic and the withdrawable rule   |
| `withdrawal-settlement.ts`                                                          | Pure mapping of a `TransferResult` to a settlement         |
| `entry-lock.repository.ts`, `entry-lock.service.ts`                                 | Lock table access and rules                                |
| `reserved.repository.ts`                                                            | Reserved amount per customer and currency                  |
| `withdrawal-balance.service.ts`                                                     | Refresh one customer's balances, build the session figures |
| `entry-sessions.controller.ts`, `entry-session.dto.ts`, `entry-session.response.ts` | Session endpoints                                          |
| `withdrawal.repository.ts`                                                          | Insert, claim, settle, list, detail, resolve queries       |
| `manual-withdrawal.dto.ts`, `withdrawal.service.ts`                                 | Entry and resolve logic                                    |
| `withdrawal-approval-handler.ts`                                                    | Approval type `WITHDRAWAL_ENTRY`                           |
| `withdrawal-sender.service.ts`, `withdrawal-processor.ts`, `withdrawal.job.ts`      | Sending, immediate kick, sweeper                           |
| `withdrawals.controller.ts`, `withdrawal-query.dto.ts`, `withdrawal-response.ts`    | List, detail, manual, resolve                              |
| `withdrawals.module.ts`                                                             | Wiring                                                     |
| `packages/shared/src/withdrawal.ts`                                                 | Status codes, bilingual labels, badge classes              |
| `apps/console/src/api/withdrawals.ts`                                               | Client calls                                               |
| `apps/console/src/pages/withdrawals/*`                                              | Entry, list, detail, resolve pages                         |

Modified: `packages/shared/src/nav.ts` and `nav.test.ts`, `packages/shared/src/index.ts`, `apps/api/src/app.module.ts`, `apps/api/src/modules/iam/approvals/approval-types.ts`, `apps/api/src/common/db/types.ts` (generated), `apps/console/src/app/router.tsx`, `apps/console/src/api/types.ts`, `apps/console/src/pages/approvals/ApprovalsPage.tsx`, `docs/openapi.*` (generated), `docs/PROJECT_OVERVIEW.md`.

---

### Task 1: Migration and generated types

**Files:**

- Create: `db/migrations/20261105000020_withdrawal.sql`
- Create: `apps/api/test/withdrawal-schema.int-spec.ts`
- Modify (generated): `apps/api/src/common/db/types.ts`

**Interfaces:**

- Produces: tables `stp.dict_withdrawal_status`, `stp.withdrawal_transaction`, `stp.withdrawal_status_history`, `stp.withdrawal_rooroo_call`, `stp.withdrawal_entry_lock` with the columns of spec §5.2–5.5; request type `WITHDRAWAL_ENTRY`; permissions; audit event types; a partial index `ix_withdrawal_reserving ON stp.withdrawal_transaction (customer_id, currency) WHERE status IN ('PENDING','PROCESSING','NEEDS_REVIEW')`.

- [ ] **Step 1: Write the integration test** `withdrawal-schema.int-spec.ts` (setup like `manual-entry.int-spec.ts`, using `testDatabase()`). Test names and assertions:
  - `refuses a second withdrawal whose external id differs only in case` — unique violation on `lower(external_transaction_id)`.
  - `requires failure_reason exactly for FAILED and NEEDS_REVIEW` — inserting `DONE` with a reason, or `FAILED` without one, violates `ck_failure_reason`.
  - `treats DONE and FAILED as final` — updating a `DONE` row raises; `NEEDS_REVIEW → DONE` and `NEEDS_REVIEW → FAILED` succeed; `NEEDS_REVIEW → PENDING` raises.
  - `freezes request_body`.
  - `allows one lock row per customer` — second insert for the same `customer_id` violates the primary key.
  - `accepts a WITHDRAWAL balance without a record` — `stp.ledger_balance` row with `source = 'WITHDRAWAL'`, `source_record_id` null succeeds; `source = 'DEPOSIT'` with null record fails; `REFRESH` with a record fails.
  - `grants the three permissions to OPERATOR and ADMIN` via `iam.has_permission`.
  - `rejects a WITHDRAWAL_ENTRY approval request without event_id` (`ck_request_target`).
  - `refuses a withdrawal insert without an approved request when approval is required` — set `iam.approval_policy` for `WITHDRAWAL_ENTRY` to the dual-approval mode used for `MANUAL_ENTRY`, restore it afterwards.

- [ ] **Step 2: Write the migration** following spec §5.1–5.6 and the patterns in `20261015000016_manual_entry_approval.sql` (request-type row, policy row `LOG_ONLY`, `ck_request_target` rebuilt with an added `WITHDRAWAL_ENTRY` branch: `num_nulls(customer_id, entry_id, txn_id, target_user_id, role_id) = 5 AND before_data IS NULL AND proposed_data ?& ARRAY['event_id','payload']`, a partial unique index on `proposed_data ->> 'event_id'` for pending `WITHDRAWAL_ENTRY` requests, and a `BEFORE INSERT` guard on `stp.withdrawal_transaction` requiring an approved request decided in the same transaction when `iam.approval_required('WITHDRAWAL_ENTRY')`). Details the implementer cannot guess:
  - `withdrawal_transaction.idempotency_key` is `NOT NULL UNIQUE`; `status` references `stp.dict_withdrawal_status`; `amount > 0`; the three ledger columns `NOT NULL`; `rooroo_available`, `reserved_amount`, `checked_at` `NOT NULL`; `ck_resolution` makes `resolved_by`, `resolved_at`, `resolution_note` all null or all set, only allowed on `DONE`/`FAILED`, note at least 5 characters; `ck_done_has_id` requires `rooroo_transaction_id` for `DONE` unless `resolved_by` is set.
  - `entered_by` must hold `WITHDRAWAL_ENTRY` and not be the SYSTEM user (trigger, like `raw.check_manual_entry`); when `approval_request_id` is set, `approved_by <> entered_by`.
  - Triggers: `stp.touch_row()` for `updated_at`; a `guard_final`-style trigger (`DONE`/`FAILED` immutable; `NEEDS_REVIEW` may only become `DONE`/`FAILED`; no other status moves backwards); freeze `request_body`; history and call tables use `stp.forbid_change()`.
  - `withdrawal_rooroo_call`: columns per spec §5.4, `UNIQUE (withdrawal_id, attempt_no)`, `result` references `stp.dict_call_result`, `ck` that `error_message` is null exactly when `result = 'SUCCESS'`.
  - `withdrawal_entry_lock`: columns per spec §5.5, unique index on `session_token`.
  - `ledger_balance`: drop `ck_ledger_balance_record`, add `CHECK ((source = 'DEPOSIT') = (source_record_id IS NOT NULL))`; `migrate:down` deletes `WITHDRAWAL` rows first and restores the old check.
  - Permissions rows (`iam.permission`: code, group `WITHDRAWAL`, name, description, sort) and `iam.role_permission` for ADMIN (`...0101`) and OPERATOR (`...0102`); `MANUAL_ENTRY` description changed to "Enter a deposit by hand".
  - Audit events in `audit.dict_event_type` (columns: code, category `DATA_CHANGE`, name, description, `human_only`, sort): `WITHDRAWAL_ENTERED` (human), `WITHDRAWAL_ROOROO_CALLED`, `WITHDRAWAL_DONE`, `WITHDRAWAL_FAILED`, `WITHDRAWAL_NEEDS_REVIEW` (not human-only), `WITHDRAWAL_RESOLVED`, `WITHDRAWAL_LOCK_TAKEN_OVER`, `WITHDRAWAL_LOCK_UNLOCKED` (human).

- [ ] **Step 3: Apply to the test database only and regenerate types.** Run: `pnpm db:reset-test` then `pnpm db:types`. If `db:types` reads `stp_db`, apply the migration there too **only after telling the user** (it is the one real database); otherwise generate from the test database. Expected: `types.ts` gains the five tables.

- [ ] **Step 4: Verify.** Run: `pnpm --filter @stp/api exec tsc --noEmit`. Expected: no errors. Hand the schema test command to the user in Task 13.

---

### Task 2: Shared package and navigation

**Files:**

- Create: `packages/shared/src/withdrawal.ts`
- Modify: `packages/shared/src/nav.ts`, `packages/shared/src/nav.test.ts`, `packages/shared/src/index.ts`
- Modify: `apps/console/src/app/router.tsx` (PAGES only after Task 11/12; here just keep the router test green by leaving new items `inSprint: false` until their pages exist)

**Interfaces:**

- Produces: `WITHDRAWAL_STATUSES = ['PENDING','PROCESSING','DONE','FAILED','NEEDS_REVIEW'] as const`, `type WithdrawalStatus`, `WITHDRAWAL_STATUS_LABEL: Record<WithdrawalStatus, Bilingual>`, `WITHDRAWAL_STATUS_CLASS: Record<WithdrawalStatus, string>` (reuse the deposit badge classes), `RESERVING_STATUSES: readonly WithdrawalStatus[]` = `PENDING, PROCESSING, NEEDS_REVIEW`.
- Produces: nav group `txn` ("Transactions" / "交易") with items in order `manual`, `deposits`, `waiting`, `wd-manual` (`/withdrawals/manual`, roles OPS, icon `edit`), `wd-tx` (`/withdrawals`, roles ALL, icon `up`). The `dep` and `wd` groups and the `wd-queue` item are gone. `manual`/`deposits`/`waiting` keep their ids, routes and `inSprint: true`.

- [ ] **Step 1: Update `nav.test.ts` first.** Assertions: a group `txn` exists with exactly those five ids in that order; no group `dep` or `wd`; no item `wd-queue`; every route still unique; update the hard-coded group and item counts to the new totals; `RESERVING_STATUSES` equals the three reserving statuses.
- [ ] **Step 2: Implement** `withdrawal.ts` and the nav change; export from `index.ts`. `wd-manual` and `wd-tx` are `inSprint: false` for now (Tasks 11 and 12 flip them).
- [ ] **Step 3: Verify.** Run: `pnpm --filter @stp/shared exec tsc --noEmit` and `pnpm --filter @stp/console exec tsc --noEmit`. Expected: no errors (the router test that asserts every `inSprint` item has a page must still hold).

---

### Task 3: Pure helpers (amounts and settlement)

**Files:**

- Create: `withdrawal.constants.ts`, `withdrawal-amounts.ts`, `withdrawal-settlement.ts`
- Test: `withdrawal-amounts.spec.ts`, `withdrawal-settlement.spec.ts`

**Interfaces:**

- Produces (`withdrawal.constants.ts`): `LOCK_LEASE_SECONDS = 120`, `LOCK_HARD_CAP_SECONDS = 600`, `SEND_LEASE_MINUTES = 15`, `PENDING_STALE_SECONDS = 60`, `RESERVING_STATUSES_SQL = ['PENDING','PROCESSING','NEEDS_REVIEW'] as const`.
- Produces (`withdrawal-amounts.ts`): `compareDecimal(a: string, b: string): -1 | 0 | 1`, `subtractDecimal(a: string, b: string): string` (result may be negative, trailing zeros trimmed, at most 18 decimals), `sumDecimals(values: readonly string[]): string`, `withdrawable(roorooAvailable: string, reserved: string): string` (never below `"0"`), `isPositiveAmount` is reused from `@stp/shared`.
- Produces (`withdrawal-settlement.ts`):

  ```ts
  export type Settlement =
    | {
        status: 'DONE';
        roorooTransactionId: string | null;
        balanceAfter: string | null;
        availableAfter: string | null;
      }
    | { status: 'FAILED'; reason: string }
    | { status: 'NEEDS_REVIEW'; reason: string };
  export function settlementOf(result: TransferResult, requested: { currency: string }): Settlement;
  ```

- [ ] **Step 1: Write the failing tests.**
  - `withdrawal-amounts.spec.ts`: `compareDecimal('10','10.000')` is 0; `compareDecimal('0.000000000000000001','0')` is 1; `subtractDecimal('100.50','0.25')` is `'100.25'`; `subtractDecimal('1','2')` is `'-1'`; `withdrawable('100','100')` is `'0'`; `withdrawable('50','80')` is `'0'`; `sumDecimals([])` is `'0'`; `sumDecimals(['0.1','0.2'])` is `'0.3'`; amount equal to withdrawable compares 0 (passes) and one 1e-18 above compares 1 (refused).
  - `withdrawal-settlement.spec.ts`, one case per outcome: `CONFIRMED` same currency → `DONE` with `roorooTransactionId = confirmed.eventId`, balances from `confirmed`; `CONFIRMED` with `confirmed.currency !== requested.currency` → `NEEDS_REVIEW` whose reason names both currencies; `REJECTED` → `FAILED`, reason contains "not debited"; `NOT_SENT` → `FAILED`, reason contains "not debited"; `APPLIED_UNCONFIRMED` → `NEEDS_REVIEW` mentioning Integral and the console's resolve action; `UNKNOWN` → `NEEDS_REVIEW` saying it must not be re-entered.
- [ ] **Step 2: Run** `pnpm --filter @stp/api exec jest withdrawal-amounts withdrawal-settlement` — expect FAIL (modules missing). (Light-testing rule: this one targeted run is fine.)
- [ ] **Step 3: Implement** both modules. `BigInt` scaled by 10^18; reject (throw) inputs that are not plain decimals, since callers validate first.
- [ ] **Step 4: Run the same command** — expect PASS.

---

### Task 4: Entry lock

**Files:**

- Create: `entry-lock.repository.ts`, `entry-lock.service.ts`, `withdrawals.module.ts` (skeleton)
- Modify: `apps/api/src/app.module.ts` (import `WithdrawalsModule`)
- Test: `apps/api/test/withdrawal-entry-lock.int-spec.ts`

**Interfaces:**

- Produces (repository, all take `Queryable`/`Tx`):
  ```ts
  export interface LockLease { customerId: string; sessionToken: string; heldBy: string; acquiredAt: Date; renewedAt: Date; expiresAt: Date; hardExpiresAt: Date }
  export interface LockHolder { customerId: string; heldBy: string; heldByName: string; acquiredAt: Date; renewedAt: Date }
  acquireLock(tx: Tx, customerId: string, userId: string): Promise<{ lease: LockLease } | { heldBy: LockHolder }>
  takeOverLock(tx: Tx, customerId: string, userId: string): Promise<{ lease: LockLease; previous: LockHolder | null }>
  renewLock(q: Queryable, token: string): Promise<LockLease | null>
  releaseLock(q: Queryable, token: string): Promise<boolean>
  forceRelease(tx: Tx, customerId: string): Promise<LockHolder | null>
  lockRowForSubmit(tx: Tx, token: string, customerId: string): Promise<LockLease | null>   // SELECT ... FOR UPDATE, unexpired and matching
  deleteLockByToken(tx: Tx, token: string): Promise<void>
  listActiveLocks(q: Queryable, exceptToken?: string): Promise<LockHolder[]>
  ```
- Produces (service `EntryLockService`): `acquire(customerId, actor)`, `takeOver(customerId, actor)` (audit `WITHDRAWAL_LOCK_TAKEN_OVER` with previous holder and age), `renew(token)` (throws 409 `ENTRY_LOCK_LOST`), `release(token)`, `unlock(customerId, actor)` (audit `WITHDRAWAL_LOCK_UNLOCKED`), `listActive(exceptToken?)`; a failed `acquire` throws `ApiError(409, 'CUSTOMER_LOCKED', ...)` whose body carries holder name, `acquiredAt`, `renewedAt`.

- [ ] **Step 1: Write the integration test** (names): `grants the lock to the first caller and refuses the second with the holder's name`; `lets different customers be locked at once`; `overwrites an expired lease`; `refuses to renew past the hard cap and extends the lease otherwise` (update `expires_at`/`hard_expires_at` directly in SQL to simulate time); `renew with an unknown token is ENTRY_LOCK_LOST`; `takeover replaces the holder in one statement and the old token then fails to renew`; `takeover of an unlocked customer behaves like acquire`; `two concurrent acquires yield exactly one lease`; `forceRelease then acquire succeeds`; `a takeover racing a submit lock: whichever commits first wins and the other fails` (two transactions on one connection pair using `lockRowForSubmit` and `takeOverLock`); `unlock and takeover each write an audit event`.
- [ ] **Step 2: Implement** per spec §5.5: acquire is `INSERT ... ON CONFLICT (customer_id) DO UPDATE ... WHERE existing.expires_at < now() OR existing.hard_expires_at < now() RETURNING`; renew sets `expires_at = least(now() + lease, hard_expires_at)` and returns null if the row is gone or past `hard_expires_at`; takeover is an unconditional upsert that also returns the previous row (read it `FOR UPDATE` in the same transaction before overwriting).
- [ ] **Step 3: Wire the skeleton module** (imports `IamModule`-style dependencies it needs for audit; check how `DepositsModule` gets `AuditService`) and add it to `app.module.ts`.
- [ ] **Step 4: Verify.** Run: `pnpm --filter @stp/api exec tsc --noEmit`.

---

### Task 5: Balance, reserved amount and session endpoints

**Files:**

- Create: `reserved.repository.ts`, `withdrawal-balance.service.ts`, `entry-session.dto.ts`, `entry-session.response.ts`, `entry-sessions.controller.ts`
- Modify: `withdrawals.module.ts`
- Test: `apps/api/test/withdrawal-sessions.int-spec.ts`

**Interfaces:**

- Consumes: Task 3 `withdrawable`, `sumDecimals`; Task 4 `EntryLockService`; `ROOROO_EX_CLIENT`; `storeRefreshedBalances` from `modules/stp/ledger-balance.repository`; `RooRooExClient.accountBalances(provider, cptyOrg)` returning `{ ok: true, accounts: [{ ledger, balances: [{ currency, balance, available }] }], asOf } | { ok: false, reason }`.
- Produces:
  ```ts
  // reserved.repository.ts
  reservedByCurrency(q: Queryable, customerId: string): Promise<Map<string, string>>   // currency -> decimal string
  // withdrawal-balance.service.ts
  export interface CurrencyFigures { currency: string; roorooBalance: string; roorooAvailable: string; reserved: string; withdrawable: string; asOf: string }
  export type BalanceResult = { ok: true; figures: CurrencyFigures[] } | { ok: false; reason: string }
  WithdrawalBalanceService.refresh(customerId: string): Promise<BalanceResult>   // reads reserved FIRST, then asks RooRooEx, stores as REFRESH, merges concurrent calls per customer
  WithdrawalBalanceService.customerLedger(customerId: string): Promise<Ledger>   // 422 when the customer is not ACTIVE or the ledger is incomplete
  ```
- Produces endpoints (spec §6.1, guarded by `WITHDRAWAL_ENTRY`): `POST /api/v1/withdrawals/entry-sessions` body `{ customerId, takeOver?: boolean }` → 201 `{ sessionToken, expiresAt, hardExpiresAt, figures }`; `POST .../entry-sessions/:token/renew` → 200 `{ expiresAt, hardExpiresAt }`; `POST .../entry-sessions/:token/refresh` → 200 `{ expiresAt, figures }`; `DELETE .../entry-sessions/:token` → 204; `DELETE /api/v1/withdrawals/entry-locks/:customerId` → 204; `GET /api/v1/withdrawals/entry-locks?exceptSession=<token>` → 200 `{ locks: [{ customerId, heldByName, acquiredAt, renewedAt }] }`.

- [ ] **Step 1: Write the integration test** with a RooRooEx client stub supplying `accountBalances` (use the module's `ROOROO_EX_CLIENT` override like other int-specs, or `mock-client` if it already implements `accountBalances`). Names: `reserved counts PENDING, PROCESSING and NEEDS_REVIEW withdrawals of that customer and currency only`; `reserved ignores DONE and FAILED`; `reserved counts pending WITHDRAWAL_ENTRY approval requests and frees them when rejected`; `session start shows figures with withdrawable = available - reserved`; `session start for a currency absent from the answer is not listed`; `RooRooEx failure returns 503 BALANCE_UNAVAILABLE and leaves no lock`; `second user gets 409 CUSTOMER_LOCKED with the holder's name`; `takeOver true replaces the lock and re-reads reserved after the swap`; `refresh failure keeps the lock`; `inactive customer or incomplete ledger is 422`; `requires WITHDRAWAL_ENTRY` (viewer gets 403); `entry-locks excludes the caller's own session`.
- [ ] **Step 2: Implement.** Order inside session start: validate customer → `acquire`/`takeOver` → `refresh`; on `ok: false` release the lock just taken and answer 503. `refresh` reads `reservedByCurrency` before calling RooRooEx (spec §6.5 explains why). Reserved SQL sums `withdrawal_transaction.amount` for the reserving statuses plus `iam.approval_request` rows with `status = 'PENDING'`, `request_type = 'WITHDRAWAL_ENTRY'`, `proposed_data -> 'payload' ->> 'customerId'` equal to the customer, amount from `proposed_data -> 'payload' ->> 'amount'` cast to `numeric`. Merge concurrent refreshes per customer id with a `Map<string, Promise<BalanceResult>>`.
- [ ] **Step 3: Verify.** Run: `pnpm --filter @stp/api exec tsc --noEmit`.

---

### Task 6: Entry (manual withdrawal) and approval

**Files:**

- Create: `manual-withdrawal.dto.ts`, `withdrawal.repository.ts` (insert part), `withdrawal.service.ts` (enter part), `withdrawal-approval-handler.ts`, `withdrawals.controller.ts` (manual endpoint), `withdrawal-response.ts`
- Modify: `withdrawals.module.ts`, `apps/api/src/modules/iam/approvals/approval-types.ts` (add `'WITHDRAWAL_ENTRY'` to `REQUEST_TYPES`)
- Test: `apps/api/test/withdrawal-entry.int-spec.ts`

**Interfaces:**

- Consumes: Tasks 3–5; `ApprovalsService.isRequired('WITHDRAWAL_ENTRY')`, `.submitNow(actor, { type, reason, proposed })`, `.register(handler)` (see `manual-entry-approval-handler.ts` for the shape: `apply(tx, request)` and `afterCommit(result)`).
- Produces:

  ```ts
  export class ManualWithdrawalDto { customerId: string; transactionId: string; currency: string; amount: string; note?: string; reason?: string }
  export type WithdrawalEntryOutcome =
    | { applied: true; withdrawal: WithdrawalResponse; created: boolean }
    | { applied: false; requestId: string };
  WithdrawalService.enter(body: ManualWithdrawalDto, sessionToken: string, idempotencyKey: string, actor: AuditActor): Promise<WithdrawalEntryOutcome>
  WithdrawalService.approveEntry(tx: Tx, request: ApprovalRequestRow): Promise<{ withdrawalId: string }>
  ```

  `POST /api/v1/withdrawals/manual` answers 201 with `{ withdrawal }`, or 202 with `{ requestId }`; replay of a stored key answers 200 with the first `{ withdrawal }`.

- [ ] **Step 1: Write the integration test** (RooRooEx stub as in Task 5; processing is disabled in tests by `matchEngineEnabled` false, so rows stay `PENDING`). Names: `stores a PENDING withdrawal with evidence figures and a history row`; `refuses an amount above withdrawable with 422 and the three figures, storing nothing`; `accepts an amount equal to withdrawable`; `ignores any balance sent in the body`; `503 BALANCE_UNAVAILABLE stores nothing and keeps the lock`; `422 keeps the lock; success deletes it in the same transaction`; `replays the first result for the same Idempotency-Key even after the lock is gone` (Review Focus); `two simultaneous submits with one token and key create one withdrawal` (Review Focus); `another user's token is ENTRY_LOCK_LOST`; `missing Idempotency-Key is 400`; `duplicate external id differing by case is 409`; `external id equal to a deposit's provider id is 409`; `with approval required: 202, no withdrawal row, reason required (400 REASON_REQUIRED), and approving by someone else stores it as the maker's entry`; `a pending request reserves funds for the next session`; `a viewer cannot enter (403)`.
- [ ] **Step 2: Implement** `enter` in the spec §6.2 order, with one deliberate change: look up `idempotency_key` **first** and return the stored withdrawal if found (200) before validating the session. Then validate customer, session (`lockRowForSubmit` inside the final transaction as well), read reserved, refresh (503 on failure), withdrawable check (422 with `{ roorooAvailable, reserved, withdrawable, checkedAt }` in the body), duplicate ids, approval branch (`proposed: { event_id: idempotencyKey, payload: {customerId, transactionId, currency, amount, note}, figures }`), else a single transaction that locks the lock row `FOR UPDATE`, inserts the withdrawal (`status PENDING`, `request_body` = the entry as submitted without `reason`, figures from the check), the first history row, audit `WITHDRAWAL_ENTERED`, and `deleteLockByToken`. Concurrent duplicates are settled by the `idempotency_key` unique index: on `23505` for that index, read and return the winner.
- [ ] **Step 3: Register the approval handler** (`type: 'WITHDRAWAL_ENTRY'`; `apply` calls `approveEntry`, which inserts as the maker in the approver's transaction with no lock check; `afterCommit` kicks processing once Task 7 exists — leave a `void`-safe call to `WithdrawalProcessor.kick`).
- [ ] **Step 4: Verify.** Run: `pnpm --filter @stp/api exec tsc --noEmit`.

---

### Task 7: Sending, processor and sweeper

**Files:**

- Create: `withdrawal-sender.service.ts`, `withdrawal-processor.ts`, `withdrawal.job.ts`
- Modify: `withdrawal.repository.ts` (claim, call log, settle, sweep queries), `withdrawals.module.ts`, `withdrawal.service.ts` (kick after commit)
- Test: `apps/api/test/withdrawal-sending.int-spec.ts`

**Interfaces:**

- Consumes: Task 3 `settlementOf`; `RooRooExClient.withdraw(request, { beforeSend })`, `integralTicket` from `@stp/rooroo-ex-client`; `upsertLedgerBalance` with `source: 'WITHDRAWAL'`; pattern of `crediting.service.ts` and `deposit-processor.ts`.
- Produces:

  ```ts
  WithdrawalSenderService.runOnce(runId: string, opts?: { onlyWithdrawalId?: string }): Promise<{ sent: number; errors: number }>
  WithdrawalProcessor.kick(withdrawalId: string): void   // fire-and-forget; no-op when config.matchEngineEnabled is false
  WithdrawalJob.run(): Promise<void>                      // @Cron('0 */5 * * * *', { name: 'withdrawal-sweeper' })
  ```

- [ ] **Step 1: Write the integration test** with `mock-client` scenarios. Names: `CONFIRMED marks DONE, stores the Integral id and balances, writes a WITHDRAWAL ledger_balance and one call row`; `CONFIRMED in a different currency becomes NEEDS_REVIEW` (Review Focus); `REJECTED becomes FAILED with "not debited"`; `NOT_SENT becomes FAILED`; `UNKNOWN and APPLIED_UNCONFIRMED become NEEDS_REVIEW and are never sent again by a second run`; `claim is exclusive: two concurrent runs call the client once`; `request body in the call log has no password or OTP`; `a PENDING row older than a minute is picked up by the sweeper`; `a PROCESSING row older than the lease becomes NEEDS_REVIEW and is not resent`; `each transition writes a history row and its audit event`.
- [ ] **Step 2: Implement** spec §6.3: claim (`UPDATE ... WHERE status = 'PENDING' ... RETURNING`, `attempt_count + 1`, history row, commit) → `beforeSend` commits audit `WITHDRAWAL_ROOROO_CALLED` → `client.withdraw({ ledger, currency, amount, notes, ticket: integralTicket(withdrawalId), externalTransactionId })` outside any transaction → insert every `CallRecord` into `withdrawal_rooroo_call` → `settlementOf` → one transaction for status, history, audit and (for `DONE`) `upsertLedgerBalance`. A thrown client error is treated like `UNKNOWN`. The job runs the sender for stale `PENDING` rows and the sweep for `PROCESSING` past `SEND_LEASE_MINUTES`; it never rethrows (see `MatchEngineJob`).
- [ ] **Step 3: Verify.** Run: `pnpm --filter @stp/api exec tsc --noEmit`.

---

### Task 8: List, detail and resolve

**Files:**

- Create: `withdrawal-query.dto.ts`
- Modify: `withdrawal.repository.ts` (list, detail, resolve), `withdrawal.service.ts` (`resolve`), `withdrawals.controller.ts`, `withdrawal-response.ts`
- Test: `apps/api/test/withdrawal-resolve.int-spec.ts`

**Interfaces:**

- Produces: `GET /api/v1/withdrawals?status=&customerId=&search=&limit=&offset=` → `{ rows: WithdrawalResponse[], total }` (newest first; `search` matches external id or customer name, escaped like `escape-like.ts`); `GET /api/v1/withdrawals/:id` → `{ withdrawal, history: HistoryEntry[], calls: CallSummary[] }` where `CallSummary` has result, http status, error message, duration and time but **no request or response body**; `POST /api/v1/withdrawals/:id/resolve` body `{ outcome: 'DEBITED' | 'NOT_DEBITED', note: string, roorooTransactionId?: string }` guarded by `WITHDRAWAL_RESOLVE` → 200 with the updated withdrawal.
- `WithdrawalService.resolve(id: string, body: ResolveWithdrawalDto, actor: AuditActor): Promise<WithdrawalResponse>`

- [ ] **Step 1: Write the integration test.** Names: `lists newest first with paging and a status filter`; `detail returns history and call summaries without bodies`; `DEBITED turns NEEDS_REVIEW into DONE and NOT_DEBITED into FAILED, both with resolver, time, note, history row and WITHDRAWAL_RESOLVED audit`; `note shorter than 5 characters is 422`; `resolving a non-NEEDS_REVIEW withdrawal is 409`; `two simultaneous resolves: one wins, the other is 409 ALREADY_RESOLVED`; `resolve calls no RooRooEx method`; `NEEDS_REVIEW keeps reserving until resolved and stops after`; `requires WITHDRAWAL_RESOLVE`; `any signed-in role may list`.
- [ ] **Step 2: Implement.** Resolve is one conditional `UPDATE ... WHERE withdrawal_id = $1 AND status = 'NEEDS_REVIEW' RETURNING`; zero rows → 409 `ALREADY_RESOLVED` (404 if the id does not exist). Controller routes: declare `GET /withdrawals/entry-locks` and the other static paths before `GET /withdrawals/:id`.
- [ ] **Step 3: Verify.** Run: `pnpm --filter @stp/api exec tsc --noEmit`.

---

### Task 9: OpenAPI and API documentation

**Files:**

- Modify: `apps/api/src/common/http/openapi.ts` (tag `Withdrawals`), generated `docs/openapi.json`, `docs/openapi.yaml`; `apps/api/test/openapi.int-spec.ts` only if it enumerates tags or operations.

- [ ] **Step 1:** Add `@ApiTags('Withdrawals')`, `@ApiOperation({ operationId })` and `@ApiErrors(...)` to every new endpoint, matching `deposits.controller.ts` style; operation ids: `startWithdrawalEntrySession`, `renewWithdrawalEntrySession`, `refreshWithdrawalEntrySession`, `endWithdrawalEntrySession`, `unlockWithdrawalCustomer`, `listWithdrawalEntryLocks`, `enterWithdrawalManually`, `listWithdrawals`, `getWithdrawal`, `resolveWithdrawal`.
- [ ] **Step 2:** Run `pnpm api:openapi`. Expected: both documents rewritten with the new paths and the `X-Entry-Session` and `Idempotency-Key` header parameters on the manual endpoint.
- [ ] **Step 3: Verify.** Run: `pnpm --filter @stp/api exec tsc --noEmit`.

---

### Task 10: Console client and types

**Files:**

- Create: `apps/console/src/api/withdrawals.ts`, `apps/console/src/api/withdrawals.test.ts`
- Modify: `apps/console/src/api/types.ts`

**Interfaces:**

- Produces (`withdrawals.ts`, using `api`/`qs` from `./http` and `newIdempotencyKey` from `./deposits`):

  ```ts
  startEntrySession(customerId: string, takeOver?: boolean): Promise<EntrySession>
  renewEntrySession(token: string): Promise<{ expiresAt: string; hardExpiresAt: string }>
  refreshEntrySession(token: string): Promise<{ expiresAt: string; figures: BalanceFigures[] }>
  endEntrySession(token: string): Promise<void>               // uses fetch keepalive-safe path
  listEntryLocks(exceptToken?: string): Promise<EntryLock[]>
  enterWithdrawal(input: ManualWithdrawalInput, token: string, idempotencyKey: string): Promise<EnteredWithdrawal | RequestOpened>
  listWithdrawals(q: WithdrawalQuery): Promise<Page<Withdrawal>>
  getWithdrawal(id: string): Promise<WithdrawalDetail>
  resolveWithdrawal(id: string, input: { outcome: 'DEBITED' | 'NOT_DEBITED'; note: string; roorooTransactionId?: string }): Promise<Withdrawal>
  ```

  Types in `types.ts` mirror the API responses; amounts are `string`.

- [ ] **Step 1: Write `withdrawals.test.ts`** (pattern of `api.test.ts`): each call hits the exact path and verb of Task 5/6/8, `enterWithdrawal` sends both headers, amounts are never converted to numbers (pattern of `amount-safety.test.ts`).
- [ ] **Step 2: Implement.** Run: `pnpm --filter @stp/console exec tsc --noEmit`.

---

### Task 11: Withdrawal entry page

**Files:**

- Create: `apps/console/src/pages/withdrawals/WithdrawalEntryPage.tsx`, `withdrawal-schema.ts`, `to-withdrawal-input.ts`, `use-entry-session.ts`, `CustomerPicker.tsx`
- Test: `WithdrawalEntryPage.test.tsx`, `withdrawal-schema.test.ts`
- Modify: `apps/console/src/app/router.tsx` (`'wd-manual': <WithdrawalEntryPage />`), `packages/shared/src/nav.ts` (`wd-manual` `inSprint: true`)

**Interfaces:**

- Consumes: Task 10 client; `PageHead`, `FormField`, `ApprovalField`, `RequestSentNotice`, `ConfirmButton`, `useApprovalRequired('WITHDRAWAL_ENTRY')` pattern from `ManualEntryPage` (check `use-approval-required.ts` for the type argument), `newRooRooTransactionId`, `newRandomTransactionId`, the customers list call in `api/customers.ts`.
- Produces: `useEntrySession(): { state: 'idle' | 'starting' | 'active' | 'lost' | 'error'; session: EntrySession | null; start(customerId, takeOver?): Promise<void>; refresh(): Promise<void>; end(): void; error: ApiError | null }` — renews every 30 s, ends the session on unmount and on `pagehide` (keepalive request), and moves to `lost` on `ENTRY_LOCK_LOST`.
- `withdrawalSchema` (zod): `customerId` uuid, `currency` non-empty, `amount` matches `AMOUNT_PATTERN` and is positive, `transactionId` matches `EXTERNAL_TRANSACTION_ID`, `note` ≤ 1000, `reason` ≤ 1000, plus a refinement taking the withdrawable figure: amount must be ≤ withdrawable for the chosen currency (currency absent from figures means 0), compared with the same scaled-decimal rule as the API (copy the helper into the console; the console does not import API code).

- [ ] **Step 1: Write the tests.** `withdrawal-schema.test.ts`: equal to withdrawable passes; above fails with a message naming withdrawable; currency not in figures fails; zero and malformed amounts fail. `WithdrawalEntryPage.test.tsx` (mock the client module): picking a customer starts a session and shows available, reserved, withdrawable and the refreshed time; `BALANCE_UNAVAILABLE` shows an error with a retry button and no form; a customer locked by someone else is disabled in the picker with "{name} is entering" and its "Unlock and enter" button asks for confirmation, then starts a session with `takeOver = true`; amount above withdrawable disables Save and shows the error text; Save opens a confirmation naming customer, amount and currency, and only the confirm button calls `enterWithdrawal`; `ENTRY_LOCK_LOST` shows the lost banner and disables Save; success clears the form and ends the session; the approval branch shows `RequestSentNotice`.
- [ ] **Step 2: Implement** per spec §4 and §4.1 (copy object `COPY` with `{ en, zh }`, `emptyForm()` that lists every field, picker polling `listEntryLocks` every 10 s while open, "Refresh balance" button, transaction-id source choice and "Generate ID" as on the deposit page, confirmation step). Lock status line: "You are entering for {customer}; lock expires at {time}".
- [ ] **Step 3: Verify.** Run: `pnpm --filter @stp/console exec tsc --noEmit` and `pnpm lint`. Manual steps for the user are listed in Task 13.

---

### Task 12: Withdrawal list, detail, resolve and approvals display

**Files:**

- Create: `apps/console/src/pages/withdrawals/WithdrawalsPage.tsx`, `WithdrawalDetail.tsx`, `ResolveWithdrawalForm.tsx`
- Test: `WithdrawalsPage.test.tsx`, `ResolveWithdrawalForm.test.tsx`
- Modify: `router.tsx` (`'wd-tx': <WithdrawalsPage />`), `nav.ts` (`wd-tx` `inSprint: true`), `apps/console/src/pages/approvals/ApprovalsPage.tsx`

**Interfaces:**

- Consumes: Task 10 `listWithdrawals`, `getWithdrawal`, `resolveWithdrawal`; `DataTable`, `Pager`, `Drawer`, `StatusBadge`, `use-paging`, `ReasonAction` patterns from `DepositsPage` and `DepositDetail`.

- [ ] **Step 1: Write the tests.** List: shows rows with status badges, status filter and search call the API with the right parameters, paging works. Detail drawer: shows history and call summaries; the Resolve action appears only for `NEEDS_REVIEW` and only when the user has `WITHDRAWAL_RESOLVE`. `ResolveWithdrawalForm.test.tsx`: two choices ("Confirmed debited", "Confirmed not debited"), note under 5 characters blocks submit, optional RooRooEx transaction id, submit calls `resolveWithdrawal` with the chosen outcome, a 409 `ALREADY_RESOLVED` is shown as "Already resolved by someone else".
- [ ] **Step 2: Implement.** In `ApprovalsPage.tsx`, show a `WITHDRAWAL_ENTRY` request as customer name (or id), currency, amount and note, reading `proposed_data.payload`; check how `MANUAL_ENTRY` rows are rendered and follow it.
- [ ] **Step 3: Verify.** Run: `pnpm --filter @stp/console exec tsc --noEmit` and `pnpm lint`; the router test must pass with both new pages registered (user runs it in Task 13).

---

### Task 13: Documentation, static checks and hand-off

**Files:**

- Modify: `docs/PROJECT_OVERVIEW.md` (withdrawals module, new tables with purpose and logic, migration 20, navigation, permissions), `docs/integrations/rooroo-ex.md` §10 (withdrawal flow now built; remove the "no withdrawal flow" bullet; note `ledger_balance.source = 'WITHDRAWAL'`), `README.md` (replace the stale "phase 1 — interface only" status section with a short current-status paragraph).

- [ ] **Step 1: Update the three documents.** Functional wording; the table descriptions come from spec §5.
- [ ] **Step 2: Static pass.** Run: `pnpm typecheck` and `pnpm exec prettier --check apps packages db/migrations scripts`. Expected: pass for the files you created (existing `docs/` warnings and the pre-existing `build_html.mjs` lint errors are not yours; report them, do not fix).
- [ ] **Step 3: Hand off to the user (run nothing on their behalf).** Give them:
  1. Static: `pnpm typecheck && pnpm lint`.
  2. Unit: `pnpm --filter @stp/api test`, `pnpm --filter @stp/shared test`, `pnpm --filter @stp/console test`.
  3. Integration (test database; run `pnpm db:reset-test` first): `pnpm test:int`, or only the new specs: `pnpm --filter @stp/api test:int -- withdrawal`.
  4. Apply the migration to the real database: `pnpm db:migrate` (they decide when).
  5. Manual steps: start `pnpm dev:api` and `pnpm dev`; sign in as an operator; (a) open Transactions and confirm the five pages; (b) Withdrawal manual entry: pick a customer, see available, reserved, withdrawable; (c) enter more than withdrawable and see Save disabled; (d) stop RooRooEx or break its credentials, pick a customer, see the error and retry; (e) open the page as a second user, see the customer greyed out, use "Unlock and enter", watch the first page report the lock lost on Save; (f) save a withdrawal and enter another for the same customer immediately, see the first one reserved; (g) set the mock client to the `unknown` scenario, see `NEEDS_REVIEW`, confirm it still reserves, resolve it, confirm the reservation is released; (h) switch the Access policy page's withdrawal entry setting to dual approval and repeat once.
  6. Decisions to confirm: default approval policy is `LOG_ONLY`; set it to require approval before going live.

---

## Self-review

**Spec coverage:** §3 navigation → Task 2 (+11/12 flip `inSprint`); §4/4.1 page and lock UI → Task 11; §5.1–5.6 tables and changes → Task 1; §6.1 endpoints → Tasks 5, 6, 8; §6.2 entry → Task 6; §6.3 sending and sweeper → Task 7; §6.4 refresh → Task 5; §6.5 reserved → Tasks 3 and 5; §6.6 resolve → Task 8; §7 approval → Tasks 1, 6, 12; §8 frontend files → Tasks 10–12; §9 tests → named in each task, run commands in Task 13; §10 decisions reflected in Global Constraints; OpenAPI and docs → Tasks 9 and 13. Unlock-and-take-over is in Tasks 4, 5 and 11.

**Deliberate differences from the spec:** the idempotency lookup precedes the lock check (spec §6.2 lists the session check second; a replay after success has no lock left). `Idempotency-Key` is required. Both are recorded above.

**Type consistency:** `LockLease`, `LockHolder`, `CurrencyFigures`, `BalanceResult`, `Settlement`, `WithdrawalEntryOutcome` are defined once (Tasks 3–6) and used with the same names in later tasks; the console mirrors the response shapes in Task 10.

**Proportion:** the plan fixes names, signatures, test names and spec values and leaves bodies to the implementer; the spec, not this plan, carries the rules.
