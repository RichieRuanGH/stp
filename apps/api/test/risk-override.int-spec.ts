import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { AuditService } from '../src/common/audit/audit.service';
import { withTx } from '../src/common/db/with-tx';
import { ApprovalsService } from '../src/modules/iam/approvals/approvals.service';
import { PolicyService } from '../src/modules/iam/policy/policy.service';
import { RiskActionsService } from '../src/modules/risk-review/risk-actions.service';
import { RiskApplyService } from '../src/modules/risk-review/risk-apply.service';
import { RiskOverrideHandler } from '../src/modules/risk-review/risk-override.handler';
import { lockCreditCandidates } from '../src/modules/stp/crediting.repository';
import type { DepositProcessor } from '../src/modules/stp/deposit-processor';
import { StatusService } from '../src/modules/stp/status.service';
import { reservedByCurrency } from '../src/modules/withdrawals/reserved.repository';
import type { WithdrawalBalanceService } from '../src/modules/withdrawals/withdrawal-balance.service';
import type { WithdrawalProcessor } from '../src/modules/withdrawals/withdrawal-processor';
import { WithdrawalService } from '../src/modules/withdrawals/withdrawal.service';
import {
  closeTestDatabase,
  createTestCustomer,
  DEV_ADMIN_ID,
  DEV_OPERATOR_ID,
  requireDevSeed,
  testConfig,
  testDatabase,
  uniqueId,
  viewerUser,
} from './db-harness';
import { must } from './must';
import {
  liveReview,
  liveWithdrawalReview,
  matchedDeposit,
  pendingWithdrawal,
  reject,
  reviewsOfDeposit,
  risk,
  timeout,
} from './risk-fixtures';
import { insertWithdrawalRow } from './withdrawal-fixtures';

jest.setTimeout(60_000);

const db = testDatabase();
const audit = new AuditService();
const status = new StatusService(audit);
const kicks: string[] = [];
const applyService = new RiskApplyService(
  db,
  status,
  audit,
  risk,
  { kick: (id: string) => kicks.push(id) } as unknown as DepositProcessor,
  { kick: (id: string) => kicks.push(id) } as unknown as WithdrawalProcessor,
  testConfig(),
);
const approvals = new ApprovalsService(db, audit);
const actions = new RiskActionsService(db, audit, risk, approvals, status);
new RiskOverrideHandler(approvals, actions, risk, audit, applyService).onModuleInit();
const withdrawals = new WithdrawalService(
  db,
  audit,
  approvals,
  undefined as unknown as WithdrawalBalanceService,
  { kick: () => undefined } as unknown as WithdrawalProcessor,
  risk,
);

const operator = () => ({ userId: DEV_OPERATOR_ID, requestId: uniqueId('op') });
const admin = () => ({ userId: DEV_ADMIN_ID, requestId: uniqueId('admin') });

beforeAll(async () => {
  await requireDevSeed();
});

afterAll(async () => {
  await closeTestDatabase();
});

const depositOf = async (txnId: string) =>
  must(
    (
      await sql<{ status: string; wc_reason: string | null }>`
      select status, wc_reason from stp.deposit_transaction where txn_id = ${txnId}::uuid`.execute(
        db,
      )
    ).rows[0],
  );

/** Changes the policy with the audit event the table demands, and puts it back afterwards. */
async function withPolicy<T>(
  patch: { reReviewEnabled?: boolean; overrideMinTimeouts?: number },
  run: () => Promise<T>,
): Promise<T> {
  const set = async (re: boolean, min: number) =>
    withTx(db, async (tx) => {
      await sql`update risk.risk_policy set re_review_enabled = ${re}, override_min_timeouts = ${min}
                 where policy_id = 1`.execute(tx);
      await audit.record(tx, {
        actor: { userId: DEV_OPERATOR_ID, requestId: uniqueId('policy') },
        eventType: 'RISK_POLICY_CHANGED',
        objectTable: 'risk.risk_policy',
        objectId: '1',
        before: {},
        after: { re, min },
      });
    });
  await set(patch.reReviewEnabled ?? true, patch.overrideMinTimeouts ?? 1);
  try {
    return await run();
  } finally {
    await set(true, 1);
  }
}

/** A deposit whose review timed out and which the apply step has moved to WC / RISK_TIMEOUT. */
async function timedOutDeposit(): Promise<{ txnId: string; reviewId: string }> {
  const txnId = await matchedDeposit();
  const review = await liveReview(txnId);
  await timeout(review.review_id);
  await applyService.runOnce();
  expect(await depositOf(txnId)).toEqual({ status: 'WAITING_CONFIRM', wc_reason: 'RISK_TIMEOUT' });
  return { txnId, reviewId: review.review_id };
}

describe('local release (channel B)', () => {
  it('is refused while the review is still SENT', async () => {
    const txnId = await matchedDeposit();
    await expect(
      actions.requestOverride({ kind: 'DEPOSIT', txnId }, 'the risk party is down', operator()),
    ).rejects.toMatchObject({ code: 'OVERRIDE_NOT_ALLOWED' });
  });

  it('is refused for an instruction the risk party already rejected', async () => {
    const txnId = await matchedDeposit();
    await reject((await liveReview(txnId)).review_id);
    await applyService.runOnce();
    await actions.reReview({ kind: 'DEPOSIT', txnId }, 'please look again', operator());
    await timeout((await liveReview(txnId)).review_id);
    await applyService.runOnce();
    expect(await depositOf(txnId)).toEqual({
      status: 'WAITING_CONFIRM',
      wc_reason: 'RISK_TIMEOUT',
    });
    await expect(
      actions.requestOverride({ kind: 'DEPOSIT', txnId }, 'they never answered', operator()),
    ).rejects.toMatchObject({ code: 'OVERRIDE_NOT_ALLOWED' });
  });

  it('is refused until the instruction has timed out override_min_timeouts times', async () => {
    const { txnId } = await timedOutDeposit();
    await withPolicy({ overrideMinTimeouts: 2 }, async () => {
      await expect(
        actions.requestOverride({ kind: 'DEPOSIT', txnId }, 'they never answered', operator()),
      ).rejects.toMatchObject({ code: 'OVERRIDE_NOT_ALLOWED' });
      // A re-review that also times out is the second timeout.
      await actions.reReview({ kind: 'DEPOSIT', txnId }, 'second try', operator());
      await timeout((await liveReview(txnId)).review_id);
      await applyService.runOnce();
      await expect(
        actions.requestOverride({ kind: 'DEPOSIT', txnId }, 'still silent', operator()),
      ).resolves.toEqual({ approvalRequestId: expect.any(String) });
    });
  });

  it('releases a timed-out deposit once a different person approves, and not before', async () => {
    const { txnId, reviewId } = await timedOutDeposit();
    const { approvalRequestId } = await actions.requestOverride(
      { kind: 'DEPOSIT', txnId },
      'the risk party has been down for an hour',
      operator(),
    );
    // Not before: asking is not enough, and the requester cannot approve their own request.
    expect((await reviewsOfDeposit(txnId)).find((r) => r.review_id === reviewId)?.status).toBe(
      'TIMEOUT',
    );
    await expect(approvals.approve(approvalRequestId, 'ok', operator())).rejects.toBeDefined();

    kicks.length = 0;
    await approvals.approve(approvalRequestId, 'checked', admin());
    const released = (await reviewsOfDeposit(txnId)).find((r) => r.review_id === reviewId);
    expect(released).toMatchObject({ status: 'APPROVED', decision_source: 'LOCAL_APPROVAL' });

    await applyService.runOnce();
    expect(await depositOf(txnId)).toEqual({ status: 'PROCESSING', wc_reason: null });
    expect((await withTx(db, (tx) => lockCreditCandidates(tx, 50, txnId))).length).toBe(1);
  });

  it('tells the approver which item it is about, whose, how much, and how often it timed out', async () => {
    const { txnId } = await timedOutDeposit();
    const { approvalRequestId } = await actions.requestOverride(
      { kind: 'DEPOSIT', txnId },
      'the risk party is down',
      operator(),
    );
    const req = await sql<{ proposed_data: Record<string, unknown> }>`
      select proposed_data from iam.approval_request where request_id = ${approvalRequestId}::uuid`.execute(
      db,
    );
    expect(req.rows[0]?.proposed_data).toMatchObject({
      transaction_id: expect.any(String),
      customer: expect.any(String),
      amount: '250.5 AUD',
      timed_out_times: '1',
    });
    const queue = await approvals.list(
      { limit: 100, offset: 0 },
      { userId: DEV_ADMIN_ID, permissions: ['RISK_OVERRIDE_APPROVE'] },
    );
    const item = queue.items.find((i) => i.row.request_id === approvalRequestId);
    expect(item?.target).toContain(String(req.rows[0]?.proposed_data['transaction_id']));
  });

  it('cannot be written by one person: a release outside an approving transaction is refused by the database', async () => {
    const { txnId, reviewId } = await timedOutDeposit();
    await expect(
      withTx(db, (tx) =>
        risk.decideLocal(tx, { reviewId, approvalRequestId: randomUUID(), reason: 'on my own' }),
      ),
    ).rejects.toThrow(/approved in this transaction/);
    // And a request approved earlier, for another review, does not count either.
    const other = await timedOutDeposit();
    const { approvalRequestId } = await actions.requestOverride(
      { kind: 'DEPOSIT', txnId: other.txnId },
      'the risk party is down',
      operator(),
    );
    await approvals.approve(approvalRequestId, 'ok', admin());
    await expect(
      withTx(db, (tx) => risk.decideLocal(tx, { reviewId, approvalRequestId, reason: 'borrowed' })),
    ).rejects.toThrow(/approved in this transaction/);
    expect((await depositOf(txnId)).wc_reason).toBe('RISK_TIMEOUT');
  });

  it('fails at approval, leaving the request pending, when the review was superseded meanwhile', async () => {
    const { txnId } = await timedOutDeposit();
    const { approvalRequestId } = await actions.requestOverride(
      { kind: 'DEPOSIT', txnId },
      'the risk party is down',
      operator(),
    );
    await actions.reReview({ kind: 'DEPOSIT', txnId }, 'try the risk party again', operator());
    await expect(approvals.approve(approvalRequestId, 'ok', admin())).rejects.toMatchObject({
      code: 'OVERRIDE_NOT_ALLOWED',
    });
    const req = await sql<{ status: string }>`
      select status from iam.approval_request where request_id = ${approvalRequestId}::uuid`.execute(
      db,
    );
    expect(req.rows[0]?.status).toBe('PENDING');
  });

  it('releases a timed-out withdrawal, which was never anything but PENDING', async () => {
    const id = await pendingWithdrawal();
    await timeout((await liveWithdrawalReview(id)).review_id);
    const { approvalRequestId } = await actions.requestOverride(
      { kind: 'WITHDRAWAL', withdrawalId: id },
      'the risk party is down',
      operator(),
    );
    await approvals.approve(approvalRequestId, 'ok', admin());
    expect((await liveWithdrawalReview(id)).status).toBe('APPROVED');
  });
});

describe('re-review', () => {
  it('sends a timed-out deposit back for review: same instruction, old review superseded and linked', async () => {
    const { txnId, reviewId } = await timedOutDeposit();
    await actions.reReview({ kind: 'DEPOSIT', txnId }, 'the risk party was down', operator());
    expect(await depositOf(txnId)).toEqual({ status: 'PROCESSING', wc_reason: null });
    const reviews = await reviewsOfDeposit(txnId);
    expect(reviews.find((r) => r.review_id === reviewId)?.status).toBe('SUPERSEDED');
    const fresh = reviews.find((r) => r.status === 'SENT');
    expect(fresh?.previous_review_id).toBe(reviewId);
    const ev = await sql<{ n: string }>`
      select count(*) as n from audit.event_log where event_type = 'RISK_RE_REVIEW_REQUESTED' and object_id = ${txnId}`.execute(
      db,
    );
    expect(Number(ev.rows[0]?.n)).toBe(1);
  });

  it('keeps a REJECTED review as evidence when the deposit is sent back', async () => {
    const txnId = await matchedDeposit();
    const old = await liveReview(txnId);
    await reject(old.review_id);
    await applyService.runOnce();
    await actions.reReview({ kind: 'DEPOSIT', txnId }, 'new information', operator());
    const reviews = await reviewsOfDeposit(txnId);
    expect(reviews.find((r) => r.review_id === old.review_id)?.status).toBe('REJECTED');
    expect(reviews.filter((r) => r.status === 'SENT')).toHaveLength(1);
  });

  it('is refused when the risk settings switch re-review off', async () => {
    const { txnId } = await timedOutDeposit();
    await withPolicy({ reReviewEnabled: false }, async () => {
      await expect(
        actions.reReview({ kind: 'DEPOSIT', txnId }, 'again', operator()),
      ).rejects.toMatchObject({
        code: 'RE_REVIEW_DISABLED',
      });
    });
    expect((await depositOf(txnId)).wc_reason).toBe('RISK_TIMEOUT');
  });

  it('is refused for a changed instruction: that is a new item, not a re-review', async () => {
    const { txnId } = await timedOutDeposit();
    await sql`update stp.deposit_transaction set amount = 999 where txn_id = ${txnId}::uuid`.execute(
      db,
    );
    await expect(
      actions.reReview({ kind: 'DEPOSIT', txnId }, 'again', operator()),
    ).rejects.toMatchObject({
      code: 'INSTRUCTION_CHANGED',
    });
  });

  it('works for a withdrawal, which stays PENDING', async () => {
    const id = await pendingWithdrawal();
    await reject((await liveWithdrawalReview(id)).review_id);
    await actions.reReview({ kind: 'WITHDRAWAL', withdrawalId: id }, 'new information', operator());
    expect((await liveWithdrawalReview(id)).status).toBe('SENT');
  });
});

describe('cancelling a pending withdrawal', () => {
  it('frees its reservation and says why', async () => {
    const { customerId } = await createTestCustomer();
    const id = await insertWithdrawalRow(customerId, { risk: 'none', amount: '40' });
    await withTx(db, (tx) => risk.open(tx, { kind: 'WITHDRAWAL', withdrawalId: id }));
    await reject((await liveWithdrawalReview(id)).review_id);
    expect((await reservedByCurrency(db, customerId)).get('USD')).toBe('40');

    await withdrawals.cancelPending(id, 'the risk party refused it', operator());

    const row = await sql<{
      status: string;
      failure_reason: string | null;
      resolved_by: string | null;
    }>`
      select status, failure_reason, resolved_by from stp.withdrawal_transaction where withdrawal_id = ${id}::uuid`.execute(
      db,
    );
    expect(row.rows[0]).toMatchObject({ status: 'FAILED', resolved_by: DEV_OPERATOR_ID });
    expect(row.rows[0]?.failure_reason).toContain('the risk party refused it');
    expect((await reservedByCurrency(db, customerId)).get('USD')).toBeUndefined();
  });

  it('is refused while the review has not rejected or timed out, and for a user who may not resolve withdrawals', async () => {
    const waiting = await pendingWithdrawal();
    await expect(
      withdrawals.cancelPending(waiting, 'changed my mind', operator()),
    ).rejects.toMatchObject({
      code: 'CANCEL_NOT_ALLOWED',
    });
    const rejected = await pendingWithdrawal();
    await reject((await liveWithdrawalReview(rejected)).review_id);
    const viewer = await viewerUser();
    await expect(
      withdrawals.cancelPending(rejected, 'not allowed to', {
        userId: viewer.userId,
        requestId: uniqueId('v'),
      }),
    ).rejects.toThrow(/may not cancel/);
  });
});

describe('the approval setting for a local release', () => {
  it('is on by default; switched off, nothing can be asked for or approved, and switched on again it works', async () => {
    const policy = new PolicyService(db, audit);
    const { txnId, reviewId } = await timedOutDeposit();
    const subject = { kind: 'DEPOSIT' as const, txnId };
    expect((await actions.availableActions(subject)).requestOverride).toBe(true);
    const { approvalRequestId } = await actions.requestOverride(
      subject,
      'the risk party has been down for an hour',
      operator(),
    );

    await policy.setApprovalMode('RISK_OVERRIDE', 'LOG_ONLY', admin());
    try {
      expect((await actions.availableActions(subject)).requestOverride).toBe(false);
      await expect(
        actions.requestOverride(subject, 'try again while it is off', operator()),
      ).rejects.toMatchObject({ code: 'OVERRIDE_NOT_ALLOWED' });
      // A request made before the switch fails when approved, and stays waiting.
      await expect(approvals.approve(approvalRequestId, 'ok', admin())).rejects.toMatchObject({
        code: 'OVERRIDE_NOT_ALLOWED',
      });
      expect((await reviewsOfDeposit(txnId)).find((r) => r.review_id === reviewId)?.status).toBe(
        'TIMEOUT',
      );
    } finally {
      await policy.setApprovalMode('RISK_OVERRIDE', 'DUAL_APPROVAL', admin());
    }

    // On again: still two people, and the waiting request can now be approved.
    await expect(approvals.approve(approvalRequestId, 'ok', operator())).rejects.toBeDefined();
    await approvals.approve(approvalRequestId, 'checked', admin());
    expect(
      (await reviewsOfDeposit(txnId)).find((r) => r.review_id === reviewId)?.decision_source,
    ).toBe('LOCAL_APPROVAL');
  });
});

describe('reading what can be done about an item', () => {
  it('does not wait for rows that another transaction holds, because it only reads', async () => {
    const { txnId } = await timedOutDeposit();
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    // The match engine, crediting or an operator's action holding the item's rows.
    const holder = withTx(db, async (tx) => {
      await sql`select 1 from risk.risk_review where deposit_txn_id = ${txnId}::uuid for update`.execute(
        tx,
      );
      await sql`select 1 from stp.deposit_transaction where txn_id = ${txnId}::uuid for update`.execute(
        tx,
      );
      await held;
    });
    await new Promise((resolve) => setTimeout(resolve, 300));
    try {
      const outcome = await Promise.race([
        actions.availableActions({ kind: 'DEPOSIT', txnId }),
        new Promise<'blocked'>((resolve) => setTimeout(() => resolve('blocked'), 3000)),
      ]);
      expect(outcome).not.toBe('blocked');
      expect(outcome).toMatchObject({ requestOverride: true });
    } finally {
      release();
      await holder;
    }
  });
});
