import { CONSOLE_SOURCE, MANUAL_CHANNEL } from '@stp/shared';
import {
  closeTestDatabase,
  createTestCustomer,
  createTestWhitelistEntry,
  DEV_OPERATOR_ID,
  requireDevSeed,
  setTestCustomerStatus,
  setTestWhitelistStatus,
  testConfig,
  testDatabase,
  uniqueBankAccount,
  senderOf,
  entryAccountOf,
  type BankAccount,
  uniqueId,
} from '../../../test/db-harness';
import { AuditService } from '../../common/audit/audit.service';
import { SYSTEM_USER_ID } from '../../common/db/db';
import { withTx } from '../../common/db/with-tx';
import { ManualAdaptor } from '../raw/adaptors/manual.adaptor';
import { IntakeService } from '../raw/intake.service';
import { RawMessageService } from '../raw/raw-message.service';
import { MatchEngineService } from './match-engine.service';
import type { DepositProcessor } from './deposit-processor';
import type { CreditingService } from './crediting.service';
import type { ApprovalsService } from '../iam/approvals/approvals.service';
import { ResolveService } from './resolve.service';
import { StatusService } from './status.service';
import { RiskReviewService } from '../risk-core/risk-review.service';

/**
 * What an operator can do to a deposit sitting in Waiting Confirm.
 *
 * Two actions, because only two can be done honestly before crediting exists: re-match, for the
 * three reasons that are about the customer, and mark failed, for all of them. Retry-crediting
 * and retry-confirm would move a deposit to PROCESSING for a step that does not exist — it would
 * sit there forever AND leave this queue, so the operator would lose sight of it.
 */
const db = testDatabase();
const audit = new AuditService();
const intake = new IntakeService(new RawMessageService(audit), audit, [new ManualAdaptor()]);
const statusService = new StatusService(audit);
const risk = new RiskReviewService();
const engine = new MatchEngineService(db, statusService, audit, risk);
// Only matching and mark-failed are exercised here, so the credit step and the immediate
// processor are not reached; `kick` is the fire-and-forget start of crediting after a match.
const resolve = new ResolveService(
  db,
  statusService,
  audit,
  undefined as unknown as CreditingService,
  { kick: () => undefined } as unknown as DepositProcessor,
  testConfig(),
  // No approval is asked for in these tests: every kind of change applies at once.
  { isRequired: () => Promise.resolve(false) } as unknown as ApprovalsService,
  risk,
);

const ACTOR = { userId: DEV_OPERATOR_ID, requestId: uniqueId('resolve-req') };

beforeAll(async () => {
  await requireDevSeed();
  // The engine claims everything pending by design, so the shared append-only database is
  // drained first and each test below owns the only work in flight.
  for (let i = 0; i < 20; i++) {
    const summary = await engine.runOnce(uniqueId('drain'), { batchSize: 200 });
    if (summary.claimed === 0) break;
  }
});
afterAll(closeTestDatabase);

async function depositFor(label: string, account: BankAccount): Promise<string> {
  const payload = {
    rail: 'FIAT',
    transactionId: uniqueId(label),
    amount: '250.50',
    currency: 'AUD',
    occurredAt: '2026-10-08T01:02:03.000Z',
    ...senderOf(account),
  };
  const result = await withTx(db, (tx) =>
    intake.receive(
      tx,
      {
        channelCode: MANUAL_CHANNEL,
        sourceAddress: CONSOLE_SOURCE,
        payloadText: JSON.stringify(payload),
        payload,
        enteredBy: DEV_OPERATOR_ID,
      },
      { userId: DEV_OPERATOR_ID, requestId: uniqueId(`req-${label}`) },
    ),
  );
  if (result.outcome !== 'CONVERTED') throw new Error(`expected CONVERTED, got ${result.outcome}`);
  return result.txnId;
}

/** A deposit parked in Waiting Confirm by a real match run, with the reason the run gave it. */
async function waitingDeposit(label: string, account: BankAccount) {
  const txnId = await depositFor(label, account);
  await engine.runOnce(uniqueId(`run-${label}`));
  const row = await depositRow(txnId);
  if (row.status !== 'WAITING_CONFIRM') {
    throw new Error(`expected WAITING_CONFIRM, got ${row.status}`);
  }
  return { txnId, reason: row.wc_reason };
}

const depositRow = (txnId: string) =>
  db
    .selectFrom('stp.deposit_transaction')
    .select(['status', 'wc_reason', 'claimed_at', 'customer_id', 'whitelist_entry_id'])
    .where('txn_id', '=', txnId)
    .executeTakeFirstOrThrow();

const historyOf = (txnId: string) =>
  db
    .selectFrom('stp.status_history')
    .select(['from_status', 'to_status', 'wc_reason', 'changed_by', 'note'])
    .where('txn_id', '=', txnId)
    .orderBy('history_id')
    .execute();

const attemptsOf = (txnId: string) =>
  db
    .selectFrom('stp.customer_match_attempt')
    .select(['attempt_id', 'result', 'method', 'matched_by', 'customer_id'])
    .where('txn_id', '=', txnId)
    .orderBy('attempt_id')
    .execute();

const eventsOf = (txnId: string) =>
  db
    .selectFrom('audit.event_log')
    .select(['event_type', 'actor_user_id'])
    .where('object_table', '=', 'stp.deposit_transaction')
    .where('object_id', '=', txnId)
    .execute();

describe('re-match', () => {
  it('matches a deposit whose whitelist entry was added after it arrived', async () => {
    /**
     * The whole point of the action, and the normal working day: a deposit lands from an account
     * nobody has whitelisted, an operator looks it up, adds the entry, and asks for the match
     * again. Before this existed there was nothing they could do — the engine only ever looks at
     * NEW deposits and deposits whose lease went stale, never at Waiting Confirm.
     */
    const account = uniqueBankAccount();
    const { txnId, reason } = await waitingDeposit('rematch-ok', account);
    expect(reason).toBe('NO_CUSTOMER_MATCH');

    const customer = await createTestCustomer();
    const entry = await createTestWhitelistEntry({
      customerId: customer.customerId,
      entryType: 'FIAT_ACCOUNT',
      currency: 'AUD',
      ...entryAccountOf(account),
    });

    const outcome = await resolve.rematch(txnId, ACTOR);

    expect(outcome.result).toBe('MATCHED');
    const row = await depositRow(txnId);
    // PROCESSING, not DONE: the deposit is matched and waiting for crediting, which is the next
    // slice. Saying DONE here would claim money moved.
    expect(row.status).toBe('PROCESSING');
    expect(row.wc_reason).toBeNull();
    expect(row.customer_id).toBe(customer.customerId);
    expect(row.whitelist_entry_id).toBe(entry.entryId);
  });

  it('answers immediately rather than waiting for the next scheduled run', async () => {
    // The operator has just fixed the thing that was wrong and is looking at the screen. A
    // re-match that only queued the work would show them no change for up to five minutes — and
    // in development, where the schedule is off, no change ever.
    const account = uniqueBankAccount();
    const { txnId } = await waitingDeposit('rematch-now', account);
    const customer = await createTestCustomer();
    await createTestWhitelistEntry({
      customerId: customer.customerId,
      entryType: 'FIAT_ACCOUNT',
      currency: 'AUD',
      ...entryAccountOf(account),
    });

    // No engine run between the call and the assertion.
    await resolve.rematch(txnId, ACTOR);
    expect((await depositRow(txnId)).customer_id).toBe(customer.customerId);
  });

  it('puts it back in Waiting Confirm when it still does not match', async () => {
    const account = uniqueBankAccount();
    const { txnId } = await waitingDeposit('rematch-still-no', account);

    const outcome = await resolve.rematch(txnId, ACTOR);

    expect(outcome.result).toBe('NO_MATCH');
    const row = await depositRow(txnId);
    expect(row.status).toBe('WAITING_CONFIRM');
    expect(row.wc_reason).toBe('NO_CUSTOMER_MATCH');
    // Back out of PROCESSING, so the claim column does not keep a lease nobody holds.
    expect(row.claimed_at).toBeNull();
  });

  it('reports the reason that applies now, not the one it was waiting on', async () => {
    /**
     * A deposit waiting on CUSTOMER_SUSPENDED whose customer is still suspended keeps that
     * reason; one whose whitelist entry has since been claimed by a second customer becomes
     * MULTIPLE_CUSTOMERS. The reason is a fresh decision every time, never carried over — the
     * row says what is wrong with it today, which is what the operator acts on.
     */
    const account = uniqueBankAccount();
    const suspended = await createTestCustomer({ status: 'SUSPENDED' });
    await createTestWhitelistEntry({
      customerId: suspended.customerId,
      entryType: 'FIAT_ACCOUNT',
      currency: 'AUD',
      ...entryAccountOf(account),
    });
    const { txnId, reason } = await waitingDeposit('rematch-suspended', account);
    expect(reason).toBe('CUSTOMER_SUSPENDED');

    // The operator reactivates the customer, then asks again.
    await setTestCustomerStatus(suspended.customerId, 'ACTIVE');

    const outcome = await resolve.rematch(txnId, ACTOR);
    expect(outcome.result).toBe('MATCHED');
    expect((await depositRow(txnId)).customer_id).toBe(suspended.customerId);
  });

  it('clears the copied customer when a re-match no longer matches', async () => {
    /**
     * `stp.check_txn_customer_copy` refuses a deposit whose `customer_id` is set unless its
     * LATEST attempt is a MATCHED one naming that same customer. So a deposit that was matched,
     * then parked in Waiting Confirm by a failed crediting call, then re-matched after its
     * whitelist entry was disabled, writes a NO_MATCH attempt — and if the old customer columns
     * stayed behind, the transaction would be refused at COMMIT.
     *
     * That state is not reachable until crediting exists, because nothing parks a MATCHED
     * deposit. It becomes reachable the moment it does, and a deferred constraint failing inside
     * an operator's click is a bad way to find out.
     */
    const account = uniqueBankAccount();
    const customer = await createTestCustomer();
    const entry = await createTestWhitelistEntry({
      customerId: customer.customerId,
      entryType: 'FIAT_ACCOUNT',
      currency: 'AUD',
      ...entryAccountOf(account),
    });
    const txnId = await depositFor('rematch-clears', account);
    await engine.runOnce(uniqueId('run-clears'));

    const matched = await depositRow(txnId);
    expect(matched.status).toBe('PROCESSING');
    expect(matched.customer_id).toBe(customer.customerId);

    // Stand in for crediting failing: the one thing that parks a matched deposit.
    await withTx(db, (tx) =>
      statusService.transition(tx, {
        txnId,
        from: 'PROCESSING',
        to: 'WAITING_CONFIRM',
        reason: 'ROOROO_DEPOSIT_FAILED',
        actor: ACTOR,
      }),
    );

    // The account moves away from this customer.
    await setTestWhitelistStatus(entry.entryId, 'DISABLED');

    const outcome = await resolve.rematch(txnId, ACTOR);

    expect(outcome.result).toBe('NO_MATCH');
    const row = await depositRow(txnId);
    expect(row.status).toBe('WAITING_CONFIRM');
    expect(row.wc_reason).toBe('NO_CUSTOMER_MATCH');
    // All three cleared together: they are one fact, and the constraint checks all of them.
    expect(row.customer_id).toBeNull();
    expect(row.whitelist_entry_id).toBeNull();
  });

  it('records a new attempt and leaves the earlier one alone', async () => {
    // `stp.customer_match_attempt` is append-only and the constraint above reads the LATEST row.
    // Editing the old attempt would destroy the record of what the engine decided the first time.
    const account = uniqueBankAccount();
    const { txnId } = await waitingDeposit('rematch-attempts', account);
    const before = await attemptsOf(txnId);

    await resolve.rematch(txnId, ACTOR);

    const after = await attemptsOf(txnId);
    expect(after).toHaveLength(before.length + 1);
    expect(after[0]?.attempt_id).toBe(before[0]?.attempt_id);
    expect(after[0]?.result).toBe(before[0]?.result);
  });

  it('records the attempt as the system’s automatic decision, and the operator as who asked', async () => {
    /**
     * The attempt stays AUTO and stays attributed to the SYSTEM user; the operator is named on
     * the status-history row and the audit event instead.
     *
     * `ck_attempt_auto` requires exactly this, and the dictionary says why: AUTO is "matched by
     * the Match Engine", MANUAL is "operator entered a RooRoo data ID". A re-match is the first
     * — the engine's own rules reached the answer, and the operator only asked for them to be
     * applied again. Attributing the decision to the person would make the audit trail say they
     * judged which customer this money belongs to, which they did not.
     *
     * (`ck_attempt_manual` also requires MANUAL to be MATCHED, so a re-match that finds nothing
     * could not be recorded as MANUAL at all.)
     */
    const account = uniqueBankAccount();
    const { txnId } = await waitingDeposit('rematch-actor', account);
    const customer = await createTestCustomer();
    await createTestWhitelistEntry({
      customerId: customer.customerId,
      entryType: 'FIAT_ACCOUNT',
      currency: 'AUD',
      ...entryAccountOf(account),
    });

    await resolve.rematch(txnId, ACTOR);

    const attempt = (await attemptsOf(txnId)).at(-1);
    expect(attempt?.method).toBe('AUTO');
    expect(attempt?.matched_by).toBe(SYSTEM_USER_ID);
    // Who asked is on the transition, which is the question an operator's work answers.
    expect((await historyOf(txnId)).at(-1)?.changed_by).toBe(DEV_OPERATOR_ID);
  });

  it('writes a history row for each leg, so the queue is not left looking untouched', async () => {
    const account = uniqueBankAccount();
    const { txnId } = await waitingDeposit('rematch-history', account);

    await resolve.rematch(txnId, ACTOR);

    const legs = (await historyOf(txnId)).map((h) => `${h.from_status}->${h.to_status}`);
    // NEW->PROCESSING and PROCESSING->WAITING_CONFIRM from the run, then the two from this call.
    expect(legs.slice(-2)).toEqual(['WAITING_CONFIRM->PROCESSING', 'PROCESSING->WAITING_CONFIRM']);
    expect((await historyOf(txnId)).at(-2)?.changed_by).toBe(DEV_OPERATOR_ID);
  });

  it('refuses a deposit that is not waiting', async () => {
    // Most likely two operators on the same row, or one with a stale page. The answer names the
    // status it is actually in, because "reload" is useless advice without it.
    const account = uniqueBankAccount();
    const txnId = await depositFor('rematch-new', account);

    await expect(resolve.rematch(txnId, ACTOR)).rejects.toMatchObject({
      status: 409,
      code: 'STATUS_CHANGED_MEANWHILE',
    });
    expect((await depositRow(txnId)).status).toBe('NEW');
  });

  it('reports a deposit that does not exist', async () => {
    await expect(
      resolve.rematch('00000000-0000-7000-8000-00000000ffff', ACTOR),
    ).rejects.toMatchObject({ status: 404, code: 'DEPOSIT_NOT_FOUND' });
  });
});

describe('mark failed', () => {
  it('closes the deposit with the reason the operator gave', async () => {
    const account = uniqueBankAccount();
    const { txnId } = await waitingDeposit('fail-ok', account);

    await resolve.markFailed(txnId, 'Sender confirmed the payment was recalled', ACTOR);

    expect((await depositRow(txnId)).status).toBe('FAILED');
    const last = (await historyOf(txnId)).at(-1);
    expect(last).toMatchObject({
      from_status: 'WAITING_CONFIRM',
      to_status: 'FAILED',
      changed_by: DEV_OPERATOR_ID,
      note: 'Sender confirmed the payment was recalled',
    });
  });

  it('refuses a blank reason', async () => {
    /**
     * decisions.md §5. FAILED is final and nobody is credited, so this note is the only record
     * of why — and the question is asked months later, by someone who was not there.
     */
    const account = uniqueBankAccount();
    const { txnId } = await waitingDeposit('fail-blank', account);

    await expect(resolve.markFailed(txnId, '   ', ACTOR)).rejects.toMatchObject({
      status: 422,
      code: 'FAILED_NOTE_REQUIRED',
    });
    expect((await depositRow(txnId)).status).toBe('WAITING_CONFIRM');
  });

  it('writes an audit event naming the operator', async () => {
    const account = uniqueBankAccount();
    const { txnId } = await waitingDeposit('fail-audit', account);

    await resolve.markFailed(txnId, 'Duplicate of an earlier deposit', ACTOR);

    const events = await eventsOf(txnId);
    const mine = events.filter((e) => e.actor_user_id === DEV_OPERATOR_ID);
    expect(mine.length).toBeGreaterThan(0);
    expect(mine.map((e) => e.event_type)).toContain('DEPOSIT_STATUS_SET');
  });

  it('refuses to reopen a deposit it already closed', async () => {
    // FAILED is final and `stp.guard_final` refuses to move it at all. A second click must be
    // told so rather than appearing to work.
    const account = uniqueBankAccount();
    const { txnId } = await waitingDeposit('fail-twice', account);
    await resolve.markFailed(txnId, 'Recalled by the sender', ACTOR);

    await expect(resolve.markFailed(txnId, 'again', ACTOR)).rejects.toMatchObject({ status: 409 });
    await expect(resolve.rematch(txnId, ACTOR)).rejects.toMatchObject({ status: 409 });
  });
});
