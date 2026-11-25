import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { AuditService } from '../src/common/audit/audit.service';
import { withTx } from '../src/common/db/with-tx';
import { StatusService } from '../src/modules/stp/status.service';
import { RiskDecisionApplier } from '../src/modules/risk-review/risk-decision.applier';
import { RiskMockVendorJob } from '../src/modules/risk-review/risk-mock-vendor.job';
import { RiskInboxJob } from '../src/modules/risk-review/risk-inbox.job';
import { RiskTimeoutJob } from '../src/modules/risk-review/risk-timeout.job';
import {
  closeTestDatabase,
  createTestCustomer,
  DEV_OPERATOR_ID,
  requireDevSeed,
  testConfig,
  testDatabase,
  uniqueId,
} from './db-harness';
import { must } from './must';
import {
  inboxRow,
  insertReviewRow,
  liveReview,
  matchedDeposit,
  reject,
  reviewsOfDeposit,
  supersede,
  timeout,
  vendorDecides,
} from './risk-fixtures';
import { insertWithdrawalRow } from './withdrawal-fixtures';

jest.setTimeout(60_000);

const db = testDatabase();
const audit = new AuditService();
const inbox = new RiskInboxJob(db, new RiskDecisionApplier(), testConfig());
const timeouts = new RiskTimeoutJob(db, testConfig());

beforeAll(async () => {
  await requireDevSeed();
});

afterAll(async () => {
  await closeTestDatabase();
});

const statusOf = async (reviewId: string) =>
  must(
    (
      await sql<{ status: string; decision_source: string | null; vendor_ref: string | null }>`
      select status, decision_source, vendor_ref from risk.risk_review where review_id = ${reviewId}::uuid`.execute(
        db,
      )
    ).rows[0],
  );

/** Writes the vendor's answer, runs the inbox job, and returns what the row says afterwards. */
async function answer(
  review: { request_no: string; payload_hash: string },
  decision: 'APPROVED' | 'REJECTED',
  hash = review.payload_hash,
) {
  const id = await vendorDecides(review.request_no, decision, hash);
  await inbox.runOnce();
  return inboxRow(id);
}

/** Switches the risk party's channel on or off, with the audit event the policy table demands. */
async function setChannel(enabled: boolean): Promise<void> {
  await withTx(db, async (tx) => {
    await sql`update risk.risk_policy set enabled = ${enabled} where policy_id = 1`.execute(tx);
    await audit.record(tx, {
      actor: { userId: DEV_OPERATOR_ID, requestId: uniqueId('policy') },
      eventType: 'RISK_POLICY_CHANGED',
      objectTable: 'risk.risk_policy',
      objectId: '1',
      before: { enabled: !enabled },
      after: { enabled },
    });
  });
}

describe('the inbox job and applyDecision', () => {
  it('APPLIED: an approval with the right hash approves the review, as the risk party', async () => {
    const txnId = await matchedDeposit();
    const review = await liveReview(txnId);
    const row = await answer(review, 'APPROVED');
    expect(row).toMatchObject({
      processing_state: 'DONE',
      result: 'APPLIED',
      review_id: review.review_id,
    });
    expect(await statusOf(review.review_id)).toEqual({
      status: 'APPROVED',
      decision_source: 'VENDOR',
      vendor_ref: 'vendor-ref',
    });
  });

  it('APPLIED: a rejection rejects the review and keeps the reason', async () => {
    const txnId = await matchedDeposit();
    const review = await liveReview(txnId);
    expect((await answer(review, 'REJECTED')).result).toBe('APPLIED');
    const r = await sql<{ status: string; decision_reason: string | null }>`
      select status, decision_reason from risk.risk_review where review_id = ${review.review_id}::uuid`.execute(
      db,
    );
    expect(r.rows[0]).toEqual({ status: 'REJECTED', decision_reason: 'not acceptable' });
  });

  it('UNKNOWN_REQUEST: an answer for a request number nobody issued changes nothing and does not throw', async () => {
    const id = await vendorDecides(uniqueId('nobody'), 'APPROVED', 'f'.repeat(64));
    await inbox.runOnce();
    expect(await inboxRow(id)).toMatchObject({
      processing_state: 'DONE',
      result: 'UNKNOWN_REQUEST',
      review_id: null,
    });
  });

  it('MISMATCH: a wrong hash is not applied and the review stays SENT', async () => {
    const txnId = await matchedDeposit();
    const review = await liveReview(txnId);
    expect((await answer(review, 'APPROVED', '0'.repeat(64))).result).toBe('MISMATCH');
    expect((await statusOf(review.review_id)).status).toBe('SENT');
  });

  it('CONFLICT: the opposite answer after a decision is not applied', async () => {
    const txnId = await matchedDeposit();
    const review = await liveReview(txnId);
    await answer(review, 'APPROVED');
    expect((await answer(review, 'REJECTED')).result).toBe('CONFLICT');
    expect((await statusOf(review.review_id)).status).toBe('APPROVED');
  });

  it('IGNORED_TERMINAL: the same answer again, and an answer for a superseded review', async () => {
    const txnId = await matchedDeposit();
    const review = await liveReview(txnId);
    await answer(review, 'APPROVED');
    expect((await answer(review, 'APPROVED')).result).toBe('IGNORED_TERMINAL');

    const other = await matchedDeposit();
    const old = await liveReview(other);
    await supersede(old.review_id);
    expect((await answer(old, 'APPROVED')).result).toBe('IGNORED_TERMINAL');
    expect((await statusOf(old.review_id)).status).toBe('SUPERSEDED');
  });

  it('IGNORED_AFTER_LOCAL: once released locally the risk party is no longer listened to, either way', async () => {
    const local = await insertReviewRow({ status: 'APPROVED', decisionSource: 'LOCAL_APPROVAL' });
    const review = { request_no: local.requestNo, payload_hash: 'a'.repeat(64) };
    expect((await answer(review, 'REJECTED')).result).toBe('IGNORED_AFTER_LOCAL');
    expect((await answer(review, 'APPROVED')).result).toBe('IGNORED_AFTER_LOCAL');
    expect(await statusOf(local.reviewId)).toMatchObject({
      status: 'APPROVED',
      decision_source: 'LOCAL_APPROVAL',
    });
  });

  it('applies a late approval on a timed-out review while the deposit is open and unchanged', async () => {
    const txnId = await matchedDeposit();
    const review = await liveReview(txnId);
    await timeout(review.review_id);
    expect((await answer(review, 'APPROVED')).result).toBe('APPLIED');
    expect((await statusOf(review.review_id)).status).toBe('APPROVED');
  });

  it('ignores a late approval when the deposit changed meanwhile', async () => {
    const txnId = await matchedDeposit();
    const review = await liveReview(txnId);
    await timeout(review.review_id);
    await sql`update stp.deposit_transaction set amount = 999 where txn_id = ${txnId}::uuid`.execute(
      db,
    );
    expect((await answer(review, 'APPROVED')).result).toBe('IGNORED_TERMINAL');
    expect((await statusOf(review.review_id)).status).toBe('TIMEOUT');
  });

  it('ignores a late approval on a withdrawal that is already closed, and an answer on a failed deposit', async () => {
    const { customerId } = await createTestCustomer();
    const closed = await insertWithdrawalRow(customerId, { status: 'FAILED', risk: 'none' });
    await sql`insert into risk.risk_review
        (review_id, request_no, withdrawal_id, direction, customer_id, ledger_provider, ledger_cpty_org,
         ledger_cpty_account, currency, amount, external_transaction_id, payload, payload_hash, status,
         expires_at, created_by)
      select ${randomUUID()}::uuid, ${uniqueId('req')}, w.withdrawal_id, 'DEBIT', w.customer_id,
             w.ledger_provider, w.ledger_cpty_org, w.ledger_cpty_account, w.currency, w.amount,
             w.external_transaction_id, '{}'::jsonb, ${'d'.repeat(64)}, 'TIMEOUT', now(), ${DEV_OPERATOR_ID}::uuid
        from stp.withdrawal_transaction w where w.withdrawal_id = ${closed}::uuid`.execute(db);
    const review = must(
      (
        await sql<{ request_no: string; payload_hash: string }>`
          select request_no, payload_hash from risk.risk_review where withdrawal_id = ${closed}::uuid`.execute(
          db,
        )
      ).rows[0],
    );
    expect((await answer(review, 'APPROVED')).result).toBe('IGNORED_TERMINAL');

    const failedDeposit = await matchedDeposit();
    const dReview = await liveReview(failedDeposit);
    await withTx(db, (tx) =>
      new StatusService(audit).transition(tx, {
        txnId: failedDeposit,
        from: 'PROCESSING',
        to: 'FAILED',
        note: 'closed by hand for this test',
        actor: { userId: DEV_OPERATOR_ID, requestId: uniqueId('close') },
      }),
    );
    expect((await answer(dReview, 'APPROVED')).result).toBe('IGNORED_TERMINAL');
    expect((await statusOf(dReview.review_id)).status).toBe('SENT');
  });

  it('CHANNEL_DISABLED: nothing is applied while the channel is off, and the views are empty', async () => {
    const txnId = await matchedDeposit();
    const review = await liveReview(txnId);
    await setChannel(false);
    try {
      const open = await sql<{ n: string }>`
        select count(*) as n from risk.v_open_review where request_no = ${review.request_no}`.execute(
        db,
      );
      expect(Number(open.rows[0]?.n)).toBe(0);
      expect((await answer(review, 'APPROVED')).result).toBe('CHANNEL_DISABLED');
      expect((await statusOf(review.review_id)).status).toBe('SENT');
    } finally {
      await setChannel(true);
    }
    const reopened = await sql<{ n: string }>`
      select count(*) as n from risk.v_open_review where request_no = ${review.request_no}`.execute(
      db,
    );
    expect(Number(reopened.rows[0]?.n)).toBe(1);
  });

  it('two jobs running together process a row once', async () => {
    const txnId = await matchedDeposit();
    const review = await liveReview(txnId);
    const id = await vendorDecides(review.request_no, 'APPROVED', review.payload_hash);
    const [a, b] = await Promise.all([inbox.runOnce(), inbox.runOnce()]);
    expect((await inboxRow(id)).result).toBe('APPLIED');
    expect(a.processed + b.processed).toBeGreaterThanOrEqual(1);
    const applied = await sql<{ n: string }>`
      select count(*) as n from risk.review_decision_inbox where review_id = ${review.review_id}::uuid
         and result = 'APPLIED'`.execute(db);
    expect(Number(applied.rows[0]?.n)).toBe(1);
  });
});

describe('the timeout job', () => {
  it('times out SENT reviews past expires_at, and only those', async () => {
    const expired = await insertReviewRow({ status: 'SENT', expiresIn: '-1 minute' });
    const fresh = await insertReviewRow({ status: 'SENT' });
    const approved = await insertReviewRow({ status: 'APPROVED', expiresIn: '-1 minute' });
    await timeouts.runOnce();
    expect((await statusOf(expired.reviewId)).status).toBe('TIMEOUT');
    expect((await statusOf(fresh.reviewId)).status).toBe('SENT');
    expect((await statusOf(approved.reviewId)).status).toBe('APPROVED');
  });

  it('still times reviews out while the channel is off, and releases nothing', async () => {
    const review = await insertReviewRow({ status: 'SENT', expiresIn: '-1 minute' });
    await setChannel(false);
    try {
      await timeouts.runOnce();
    } finally {
      await setChannel(true);
    }
    expect((await statusOf(review.reviewId)).status).toBe('TIMEOUT');
  });

  it('leaves a decided deposit review alone', async () => {
    const txnId = await matchedDeposit();
    const review = await liveReview(txnId);
    await reject(review.review_id);
    await timeouts.runOnce();
    expect((await reviewsOfDeposit(txnId))[0]?.status).toBe('REJECTED');
  });
});

describe('the stand-in risk party (development only)', () => {
  const standIn = (scenario: 'approve' | 'reject' | 'silent' | 'mismatch') =>
    new RiskMockVendorJob(db, { ...testConfig(), riskMode: 'mock', riskMockScenario: scenario });

  it.each([
    ['approve', 'APPROVED', 'APPLIED'],
    ['reject', 'REJECTED', 'APPLIED'],
    ['mismatch', 'SENT', 'MISMATCH'],
  ] as const)(
    '%s: answers through the inbox, so the real rules run',
    async (scenario, status, result) => {
      const txnId = await matchedDeposit();
      const review = await liveReview(txnId);
      await standIn(scenario).runOnce();
      await inbox.runOnce();
      expect((await statusOf(review.review_id)).status).toBe(status);
      const row = await sql<{ result: string }>`
      select result from risk.review_decision_inbox where request_no = ${review.request_no}`.execute(
        db,
      );
      expect(row.rows.map((r) => r.result)).toEqual([result]);
    },
  );

  it('silent: writes nothing, and answers each review only once', async () => {
    const txnId = await matchedDeposit();
    const review = await liveReview(txnId);
    await standIn('silent').runOnce();
    expect((await statusOf(review.review_id)).status).toBe('SENT');
    const approving = standIn('approve');
    await approving.runOnce();
    await approving.runOnce();
    const rows = await sql<{ n: string }>`
      select count(*) as n from risk.review_decision_inbox where request_no = ${review.request_no}`.execute(
      db,
    );
    expect(Number(rows.rows[0]?.n)).toBe(1);
  });
});
