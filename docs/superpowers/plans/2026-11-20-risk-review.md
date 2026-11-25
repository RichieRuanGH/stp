# External Risk Review (risk-review) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** No deposit credit or withdrawal debit reaches RooRooEx without an approval from the external risk party (or a two-person local override), and every completed transfer is reported back to the risk party for confirmation, all through tables in one `risk` schema.

**Architecture:** A `risk` schema holds the review rows, two insert-only inboxes the risk party writes, two read-only views it reads, a one-row policy table and the completion reports. A `risk-core` Nest module (hash, `open()`, repository) is imported by `stp` and `withdrawals`, so the money gates stay raw SQL inside their claim queries with no module cycle; a `risk-review` module on top owns the jobs, the decision applier, the stp-side apply step, completion reports, the local override handler and the endpoints.

**Tech Stack:** NestJS 11, Kysely (`sql` tag), dbmate SQL migrations, `@nestjs/schedule`, Jest (`*.spec.ts` unit, `*.int-spec.ts` on `stp_db_test`), React 19 + Vite + TanStack Query console.

**Spec:** `stp/docs/superpowers/specs/2026-11-20-risk-review-design.md` (v5, approved). Read it first: this plan only records what the spec leaves to the implementer. Section numbers below (§) refer to it.

## Global Constraints

- **Do not commit or push.** The user commits afterwards. Skip every commit step a template would have.
- **Testing is light.** Write the tests named below, but run yourself only `pnpm typecheck`, `pnpm lint`, the migration commands in Task 1 and the money-gate tests (Task 2). Give the user the other test commands. Console: manual test steps, no tests.
- Code and comments in English; console copy is bilingual `{ en, zh }` like the existing pages' `COPY`.
- **Only one new schema: `risk`.** Never add objects to `audit`; only call `audit.require_event` and `AuditService`. No `risk_exchange`, no `risk_connection`, no `risk_message`, no HTTP callback, no `RiskVendorClient`, no `packages/risk-client`, no `PENDING_SEND`.
- `risk` tables and views never reference `stp`/`customer` (no FKs). The one exception is the local-override trigger reading `iam` through one `iam` function.
- Amounts are **strings** end to end; use the existing `trimDecimal`/`normalizeDecimal`; never a JS `number`.
- The vendor role `risk_vendor` gets object-level grants only: never `GRANT ... ON ALL TABLES IN SCHEMA risk`, never default privileges for it. Roles are cluster-wide: create it in `db/create-databases.sql`, grant in the migration inside `IF EXISTS (select from pg_roles ...)`.
- Gate, wherever it appears, compares the review's **instruction columns** with the live row; it never computes a hash in SQL.
- Never print or log secrets, tokens, or the vendor role's password.
- Permissions: `RISK_VIEW`, `RISK_MANAGE`, `RISK_OVERRIDE_REQUEST`, `RISK_OVERRIDE_APPROVE`; request type `RISK_OVERRIDE`; approve permission granted to ADMIN only. No permission lets one person release alone.
- `ck_request_target` must be rebuilt from the **up** version in `db/migrations/20261105000020_withdrawal.sql:236-250` (ends `ELSE false`); the down migration restores that version.

## Review Focus

- Approved review, then the deposit is re-matched to another customer or its amount edited: the claim must return nothing and a new review opens (Task 2 test).
- Amounts `1.30` and `1.3` must hash equal; a different currency or ledger must not (Task 2 unit test).
- A vendor row for an unknown, superseded or already-decided `request_no`, or with a wrong `payload_hash`: recorded with the right `result`, never throws, never changes the review (Task 3 test).
- `risk_policy.enabled = false`: views return no rows, new inbox rows become `CHANNEL_DISABLED`, reviews still time out and nothing is released (Task 3 test).
- Late approval on a withdrawal that was cancelled, or a deposit marked failed: recorded as `IGNORED_TERMINAL`, no resurrection (Task 3 test).
- Two inbox jobs running together: each row is processed once (Task 3 test).
- A DONE deposit reached through `applyConfirm` or the event query, and a DONE withdrawal with no RooRooEx id, each get exactly one completion report (Task 5 test).

---

## File Structure

| Path | Responsibility |
| --- | --- |
| `db/migrations/20261120000029_risk_review.sql` | All DB objects (Task 1) |
| `db/create-databases.sql` | `risk_vendor` login role |
| `apps/api/src/modules/risk-core/` | `risk-hash.ts`, `risk-review.repository.ts`, `risk-review.service.ts` (`open`, `decideLocal`), `risk-core.module.ts` |
| `apps/api/src/modules/risk-review/` | `risk-decision.applier.ts`, `risk-inbox.job.ts`, `risk-timeout.job.ts`, `risk-mock-vendor.job.ts`, `risk-apply.service.ts` (+ job), `completion-report.service.ts` (+ job), `risk-override.handler.ts`, `risk-actions.service.ts`, `risk-review.controller.ts`, DTOs, `risk-review.module.ts` |
| `apps/api/src/config/app-config.ts` | `riskMode`, `riskJobsEnabled`, `riskMockScenario` |
| Modified gates | `stp/crediting.repository.ts`, `stp/match-engine.repository.ts`, `withdrawals/withdrawal.repository.ts` |
| Modified callers of `open` | `stp/match-engine.service.ts`, `stp/resolve.service.ts`, `stp/crediting.service.ts`, `withdrawals/withdrawal.service.ts` |
| `packages/shared/src/status.ts` | Two new wait reasons |
| `apps/console/src/` | Risk block on deposit/withdrawal detail, filters, override and re-review actions, policy page |

---

### Task 1: Migration, vendor role, shared reasons

**Files:**
- Create: `db/migrations/20261120000029_risk_review.sql`, `apps/api/test/risk-schema.int-spec.ts`
- Modify: `db/create-databases.sql`, `packages/shared/src/status.ts`, `apps/api/src/common/db/types.ts` (regenerate with `pnpm db:types`), `.env.example`

**Interfaces:**
- Produces (SQL objects, names exact): schema `risk`; tables `risk_review`, `review_decision_inbox`, `risk_policy`, `completion_report`, `completion_ack_inbox`, `dict_risk_status`, `dict_decision_source`, `dict_inbox_result`; views `v_open_review`, `v_inbox_result`, `v_completion_report`, `v_completion_ack_result`; function `iam.request_approved_in_this_tx(p_request_id uuid, p_type text) returns boolean` (or equivalent) used by the override trigger; `stp.dict_wc_reason` gains `RISK_REJECTED`, `RISK_TIMEOUT`; `stp.withdrawal_guard` allows `PENDING → FAILED` (needs non-empty `failure_reason`); `iam.dict_request_type` gains `RISK_OVERRIDE`; `iam.permission` gains the four permissions.
- Produces (TS): `WaitingConfirmReason` includes `'RISK_REJECTED' | 'RISK_TIMEOUT'`, with `REASON_LABEL` bilingual entries.

- [ ] **Step 1: Write `risk-schema.int-spec.ts` (fails first).** Tests: `rejects a second active review for the same deposit` (insert two `SENT`, expect unique violation); `allows a second review once the first is REJECTED`; `refuses status transitions outside the spec` (e.g. `REJECTED→APPROVED`, `SENT→SENT`); `APPROVED needs vendor_ref for VENDOR and approval_request_id for LOCAL_APPROVAL`; `LOCAL_APPROVAL is refused without a RISK_OVERRIDE request approved in this transaction`; `LOCAL_APPROVAL is refused when the same instruction was REJECTED`; `LOCAL_APPROVAL is refused from SENT`; `instruction columns cannot be updated`; `vendor columns of an inbox row cannot be updated`; `risk_vendor privileges equal the allow-list` using `has_table_privilege` / `has_column_privilege` over every relation in `risk` (fail on any extra or missing privilege; also assert no privilege on `stp`, `customer`, `iam`, `raw`, `audit` schemas via `has_schema_privilege(..., 'USAGE')`).
- [ ] **Step 2: Write the migration** per §4 (columns, CHECKs, partial unique indexes on `(deposit_txn_id)` and `(withdrawal_id)` `WHERE status IN ('SENT','APPROVED')`, transition and immutability triggers, override trigger, `risk_policy` single row with `audit.require_event` deferred trigger and the §4.3 defaults, views `security_barrier` hiding rows when `risk_policy.enabled` is false, `completion_report` unique `request_no` and unique per subject). `risk.forbid_change()` is its own copy. Revoke PUBLIC on `risk` objects and function execution. Grants to `risk_vendor` per §4.5, wrapped in `IF EXISTS (select from pg_roles where rolname = 'risk_vendor')`. Also: the two `stp`/`iam` changes in the Interfaces block; rebuild `ck_request_target` from the withdrawal migration's up version plus the `RISK_OVERRIDE` branch of §9.5. Down migration reverses everything and restores the old `ck_request_target`.
- [ ] **Step 3: Add the `risk_vendor` role** to `db/create-databases.sql` (login role, password from a `-v` variable like `stp_password`, no secret in the file), plus `scripts/db.sh create` passing the variable only if one is already read from `.env` (do not invent a secret; if unset, skip creating the role).
- [ ] **Step 4: Apply and round-trip.** Run `pnpm db:migrate`, `pnpm db:rollback`, `pnpm db:migrate`, `pnpm db:reset-test`, then `pnpm db:types`. Expected: all succeed; `types.ts` now has `risk.*` tables.
- [ ] **Step 5: Shared reasons.** Add the two reasons to `packages/shared/src/status.ts` (type, `WAITING_CONFIRM_REASONS`, `REASON_LABEL` with `b('Risk rejected','风控拒绝')`, `b('Risk timed out','风控超时')`). `.env.example`: names only for `STP_RISK_MODE`, `STP_RISK_JOBS_ENABLED`, `STP_RISK_MOCK_SCENARIO`.
- [ ] **Step 6: Verify.** `pnpm typecheck` passes; give the user `pnpm --filter @stp/api test:int -- risk-schema` to run.

### Task 2: `open()`, hash, and the three SQL gates

**Files:**
- Create: `modules/risk-core/risk-hash.ts`, `risk-hash.spec.ts`, `risk-review.repository.ts`, `risk-review.service.ts`, `risk-core.module.ts`, `apps/api/test/risk-gate.int-spec.ts`
- Modify: `stp/crediting.repository.ts` (`lockCreditCandidates`, §10.1), `stp/match-engine.repository.ts` (`claimDeposits`, §10.3), `withdrawals/withdrawal.repository.ts` (`claimPending`, §10.2), `stp/match-engine.service.ts` (call `open` in the match transaction), `stp/resolve.service.ts` (`rematch`, and `retryCredit` via `crediting.service.ts` `reopen` branch), `withdrawals/withdrawal.service.ts` (`approveEntry`), the three owning modules to import `RiskCoreModule`

**Interfaces:**
- Produces:
  - `export interface ReviewInstruction { direction: 'CREDIT'|'DEBIT'; subjectType: 'DEPOSIT'|'WITHDRAWAL'; subjectId: string; externalTransactionId: string; currency: string; amount: string; customerId: string; ledgerProvider: string; ledgerCptyOrg: string; ledgerCptyAccount: string }`
  - `export function instructionHash(i: ReviewInstruction): string` (§5 rules, `v: 1`, sorted keys, SHA-256 hex)
  - `export type ReviewSubject = { kind: 'DEPOSIT'; txnId: string } | { kind: 'WITHDRAWAL'; withdrawalId: string }`
  - `RiskReviewService.open(tx: Tx, subject: ReviewSubject, opts?: { resubmit?: { note: string; actor: AuditActor } }): Promise<{ reviewId: string; requestNo: string; opened: boolean }>` implementing the three §6.1 rules
  - `RiskReviewService.decideLocal(tx: Tx, input: { reviewId: string; approvalRequestId: string; reason: string }): Promise<void>` (Task 6 calls it)
  - `RiskReviewRepository.loadInstruction(q: Queryable, subject: ReviewSubject): Promise<ReviewInstruction | null>`
- Consumes: Task 1 tables.

- [ ] **Step 1: Write `risk-hash.spec.ts`:** `hashes 1.30 and 1.3 equally`; `changes with currency, customer, ledger triple, external id`; `ignores key order and extra fields not in the list`.
- [ ] **Step 2: Write `risk-gate.int-spec.ts`:** `a matched deposit with no review is not claimed for crediting`; `an APPROVED review releases it`; `a SENT, REJECTED or TIMEOUT review does not`; `re-matching to another customer or editing the amount stops the claim and opens a new review`; `a matched deposit with any non-superseded review is not reclaimed by the match engine even with a stale lease`; `a PENDING withdrawal is claimed only with a matching APPROVED review`; `open() does not reopen a REJECTED or TIMEOUT review of the same instruction unless resubmit is set`; `open() supersedes reviews of a different instruction`; `an unchanged instruction keeps the existing approval after a retry`.
- [ ] **Step 3: Implement the hash and `open()`** (algorithm fixed by §5 and §6.1; `expires_at` from `risk_policy.timeout_minutes_*`; `request_no` is a uuidv7 string; payload fields per §5 sourced via `loadInstruction` plus the deposit's parsed sender fields).
- [ ] **Step 4: Add the three gates** exactly as the SQL in §10.1–10.3; wire `open` into the five callers listed above (a failed `open` must roll the caller's transaction back).
- [ ] **Step 5: Run** `pnpm --filter @stp/api test:int -- risk-gate` and `pnpm --filter @stp/api test -- risk-hash`. Expected: PASS. These two are the money gate; run them yourself.

### Task 3: Inbox job, `applyDecision`, timeout, mock vendor, module and config

**Files:**
- Create: `modules/risk-review/risk-decision.applier.ts`, `risk-inbox.job.ts`, `risk-timeout.job.ts`, `risk-mock-vendor.job.ts`, `risk-review.module.ts`, `apps/api/test/risk-decision.int-spec.ts`
- Modify: `config/app-config.ts` (+ `app-config.spec.ts`), `app.module.ts`

**Interfaces:**
- Consumes: Task 2 service/repository.
- Produces: `RiskDecisionApplier.apply(tx: Tx, inboxRow: InboxRow): Promise<InboxResult>` (steps and results of §6.2; result type is the union of the §4.2 values); `RiskTimeoutJob.run()`; config fields `riskMode: 'mock' | 'live'`, `riskJobsEnabled: boolean`, `riskMockScenario: 'approve' | 'reject' | 'silent' | 'mismatch'`; `RiskApplyKick` is not needed here (Task 4 provides `RiskApplyService.kick()`; inject it lazily or call through `forwardRef` only if a cycle appears).

- [ ] **Step 1: Write `risk-decision.int-spec.ts`:** one test per result: `APPLIED`, `UNKNOWN_REQUEST`, `MISMATCH` (wrong `payload_hash`), `CONFLICT` (opposite vendor decision after a decided one; and the unique-index race caught, not thrown), `IGNORED_TERMINAL`, `IGNORED_AFTER_LOCAL` (seed a LOCAL_APPROVAL review), `CHANNEL_DISABLED`; `a late APPROVED on a TIMEOUT review applies`; `the same inbox row is processed once by two concurrent jobs`; `the timeout job only times out SENT reviews past expires_at`; `with enabled=false views are empty and reviews still time out`.
- [ ] **Step 2: Implement the applier and jobs.** `RiskInboxJob` runs every 5 s, `FOR UPDATE SKIP LOCKED` on `processing_state = 'PENDING'`, one transaction per row, never rethrows (log and continue, as `MatchEngineJob` does); `RiskTimeoutJob` every minute. Both jobs return at once unless `config.riskJobsEnabled`. `completion_ack_inbox` rows are routed to Task 5's `applyAck` (stub the call until Task 5).
- [ ] **Step 3: Mock vendor.** Only active when `riskMode === 'mock'` and `riskJobsEnabled`; reads `risk.v_open_review` and inserts into `risk.review_decision_inbox` per `riskMockScenario` (echoing `payload_hash`, or a wrong one for `mismatch`); never writes `risk_review`. Config parsing refuses `mock` when the environment is production, using the existing environment flag in `app-config.ts` (read how `MATCH_ENGINE_ENABLED` and the other flags are parsed and follow it); add the unit test in `app-config.spec.ts`.
- [ ] **Step 4: Wire** `RiskReviewModule` into `app.module.ts`.
- [ ] **Step 5: Verify.** `pnpm typecheck`; give the user `pnpm --filter @stp/api test:int -- risk-decision`.

### Task 4: stp-side apply step and the `RISK_*` restrictions

**Files:**
- Create: `modules/risk-review/risk-apply.service.ts`, `risk-apply.job.ts`, `apps/api/test/risk-apply.int-spec.ts`
- Modify: `stp/resolve.service.ts` (reject `rematch`, `retryCredit`, `editDeposit` under `RISK_*`; include `requireRooRooFailure`), `risk-review.module.ts`

**Interfaces:**
- Consumes: `StatusService.transition`, `DepositProcessor.kick`, `WithdrawalProcessor` kick (name per `withdrawals/withdrawal-processor.ts`), `RiskReviewService.open`.
- Produces: `RiskApplyService.runOnce(): Promise<{ ensured: number; applied: number }>` and `RiskApplyService.kick(): void` implementing §8 exactly (ensure-review without reopening rejected/timed-out instructions; the four deposit cases; withdrawals untouched except kicking on APPROVED); the job runs every minute.

- [ ] **Step 1: Write `risk-apply.int-spec.ts`:** `REJECTED moves a PROCESSING deposit to WAITING_CONFIRM/RISK_REJECTED`; `TIMEOUT moves it to RISK_TIMEOUT`; `a late APPROVED brings WC/RISK_TIMEOUT back to PROCESSING only when the instruction is unchanged`; `a REJECTED withdrawal stays PENDING`; `the ensure step opens a review for a matched deposit with none, and never for one with a REJECTED review of the same instruction`; `running twice changes nothing the second time`; `rematch and retryCredit are refused under RISK_REJECTED and RISK_TIMEOUT`.
- [ ] **Step 2: Implement** per §8 and §11 (status transitions through `StatusService`, audit event `RISK_DECISION_APPLIED`, actor `SYSTEM_USER_ID`).
- [ ] **Step 3: Verify.** `pnpm typecheck`; give the user the test command.

### Task 5: Completion reports and acknowledgements

**Files:**
- Create: `modules/risk-review/completion-report.service.ts`, `completion-report.job.ts`, `apps/api/test/risk-completion.int-spec.ts`
- Modify: `risk-inbox.job.ts` (route `completion_ack_inbox` rows to `applyAck`)

**Interfaces:**
- Produces: `CompletionReportService.runOnce(): Promise<number>` (reports created) and `CompletionReportService.applyAck(tx: Tx, row: AckInboxRow): Promise<AckResult>` with results `APPLIED | UNKNOWN_REQUEST | MISMATCH | IGNORED_ALREADY_ACKED | CHANNEL_DISABLED`; `report_hash` uses the §5 canonical rules over: `v`, `direction`, `subjectType`, `subjectId`, `requestNo`, `currency`, `amount`, `externalTransactionId`, `rooRooTransactionId` (null allowed), ledger triple.

- [ ] **Step 1: Write `risk-completion.int-spec.ts`:** `a DONE deposit with an APPROVED review gets exactly one report (second run adds none)`; `the report's RooRooEx id comes from the deposit's single MATCHED deposit_match row`; `a deposit DONE through applyConfirm gets a report with confirm_source MANUAL_QUERY`; `a DONE withdrawal resolved manually without a RooRooEx id gets a report with a null id`; `a deposit still WAITING_CONFIRM gets none`; `a DONE deposit with no review gets none`; `an ack with a wrong report_hash is MISMATCH and changes nothing`; `CONFIRMED then an opposite ack is IGNORED_ALREADY_ACKED`; `DISCREPANCY writes an audit event and never changes the deposit`.
- [ ] **Step 2: Implement** per §7. The scan runs every **30 seconds** (no per-path kick: it avoids a module cycle and covers every DONE path; update §7.2 of the spec to say so). Reads `stp` read-only; inserts into `risk.completion_report` in one transaction per subject, relying on the unique indexes for idempotence.
- [ ] **Step 3: Verify.** `pnpm typecheck`; give the user the test command.

### Task 6: Local override (channel B), re-review, cancel withdrawal

**Files:**
- Create: `modules/risk-review/risk-override.handler.ts`, `risk-actions.service.ts`, `apps/api/test/risk-override.int-spec.ts`
- Modify: `withdrawals/withdrawal.repository.ts` and `withdrawal.service.ts` (cancel `PENDING → FAILED` writing history), `risk-review.module.ts`

**Interfaces:**
- Consumes: `ApprovalsService.register` / the submit method used by `withdrawal.service.ts` for `WITHDRAWAL_ENTRY` (read it and follow it), `RiskReviewService.decideLocal`, `RiskReviewService.open`.
- Produces: `RiskActionsService.requestOverride(subject: ReviewSubject, reason: string, actor: Actor): Promise<{ approvalRequestId: string }>` (checks §9.1 conditions 1–4, always submits, never executes directly); the `RISK_OVERRIDE` handler (`apply` re-checks §9.1 and the stored `payload_hash`, then `decideLocal`; `afterCommit` kicks `RiskApplyService`); `RiskActionsService.reReview(subject: ReviewSubject, note: string, actor: Actor): Promise<void>` (needs `re_review_enabled`; same instruction only; deposit goes `WAITING_CONFIRM → PROCESSING`); `WithdrawalService.cancelPending(withdrawalId: string, reason: string, actor: Actor): Promise<void>` (permission `WITHDRAWAL_RESOLVE`).

- [ ] **Step 1: Write `risk-override.int-spec.ts`:** `override is refused while the review is SENT`; `refused when the same instruction was REJECTED`; `refused below override_min_timeouts`; `the requester cannot approve their own request`; `approving writes LOCAL_APPROVAL and releases the deposit`; `with approval_policy set to LOG_ONLY a single person still cannot release` (direct `decideLocal` outside an approving transaction fails on the trigger); `approval after the review was superseded fails`; `reReview is refused when re_review_enabled is false`, `refused for a changed instruction`, supersedes the old TIMEOUT review; `cancelPending frees the reservation`.
- [ ] **Step 2: Implement** per §9 and §11. The handler's request `proposed_data` is `{ review_id, payload_hash, subject: { kind, id }, reason }`.
- [ ] **Step 3: Verify.** `pnpm typecheck`; give the user the test command.

### Task 7: Endpoints

**Files:**
- Create: `modules/risk-review/risk-review.controller.ts`, DTOs beside it, `apps/api/test/risk-endpoints.int-spec.ts`
- Modify: `apps/api/docs`/OpenAPI via `pnpm api:openapi`, `modules/deposits/deposit-response.ts` and `withdrawals/withdrawal-response.ts` (add a `risk` block), list query DTOs (risk filter)

**Interfaces:**
- Produces (all under `/api/v1/risk`, session guard and the permission shown): `GET /reviews?subject=…` and `GET /reviews/:id` (`RISK_VIEW`; includes completion report and ack state); `POST /reviews/re-review` (`RISK_MANAGE`); `POST /reviews/override-request` (`RISK_OVERRIDE_REQUEST`); `GET`/`PUT /policy` (`RISK_VIEW` / `RISK_MANAGE`, `PUT` writes an audit event in the same transaction); `POST /api/v1/withdrawals/:id/cancel` (`WITHDRAWAL_RESOLVE`). Deposit and withdrawal responses gain `risk: { status, requestNo, decisionSource, decidedAt, reason, completion: { state, overdue } | null }` and the list queries gain `riskState` (`WAITING | REJECTED | TIMEOUT | ACK_DISCREPANCY`).

- [ ] **Step 1: Write `risk-endpoints.int-spec.ts`:** `every endpoint refuses a caller without its permission`; `PUT /policy writes an audit event`; `the deposit response carries the risk block`; `riskState filters deposits`.
- [ ] **Step 2: Implement** controller, DTOs and response fields; follow the existing controllers' decorators and error style.
- [ ] **Step 3: Regenerate and check.** `pnpm api:openapi`, then `pnpm api:openapi:check` (expected: no diff), `pnpm typecheck`, `pnpm lint`.

### Task 8: Console

**Files:**
- Modify/Create under `apps/console/src/` following the existing deposit and withdrawal detail pages, list pages, approval queue page and administration pages (read them first and copy their structure and `COPY` bilingual pattern).

- [ ] **Step 1: Risk block** on deposit and withdrawal detail: status, request no, decision source, decided time, vendor ref, reason, review chain, completion state (pending / confirmed / discrepancy / overdue).
- [ ] **Step 2: Actions**: "Request re-review" (needs `RISK_MANAGE`, reason required, hidden when policy disables it), "Request local release" (`RISK_OVERRIDE_REQUEST`, only when the review is `TIMEOUT` and the API says eligible), "Cancel withdrawal" (`WITHDRAWAL_RESOLVE`, only for a PENDING withdrawal with a REJECTED or TIMEOUT review). Hide each button without its permission.
- [ ] **Step 3: Lists and queue**: risk filter on deposit and withdrawal lists; `RISK_OVERRIDE` requests in the approval queue show the subject, amount, customer, timeout count and the requester's reason; `RISK_REJECTED` and `RISK_TIMEOUT` labels from `@stp/shared`.
- [ ] **Step 4: Policy page** under Administration (read `GET /policy`, save with `PUT /policy`, `RISK_MANAGE` only).
- [ ] **Step 5: Verify.** `pnpm typecheck` and `pnpm lint`; give the user manual steps: (1) start the API with `STP_RISK_MODE=mock`, scenario `approve`, enter a manual deposit, watch it reach DONE and a completion report appear; (2) scenario `reject`: the deposit stops at Waiting Confirm "Risk rejected", re-review is offered, local release is not; (3) scenario `silent`: after 15 minutes the deposit shows "Risk timed out", request local release as one user and approve as another; (4) policy page: switch `enabled` off and confirm nothing is released.

---

## Self-review notes

- Spec coverage: §4 → T1; §5, §6.1, §10, §11 table → T2; §6.2, §6.3, §13 → T3; §8 → T4; §7 → T5; §9, §11 → T6; §14 → T7, T8; §4.5 allow-list test → T1.
- Interfaces named once: `open`, `decideLocal`, `loadInstruction`, `instructionHash`, `RiskApplyService.kick`, `CompletionReportService.applyAck`, `RiskActionsService`.
- Deviation from the spec, recorded: completion scan every 30 s with no per-path kick (Task 5), to avoid a module cycle.
