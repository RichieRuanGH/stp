import { sql } from 'kysely';
import { AuditService } from '../src/common/audit/audit.service';
import { RiskApplyService } from '../src/modules/risk-review/risk-apply.service';
import { StatusService } from '../src/modules/stp/status.service';
import type { DepositProcessor } from '../src/modules/stp/deposit-processor';
import { ResolveService } from '../src/modules/stp/resolve.service';
import type { CreditingService } from '../src/modules/stp/crediting.service';
import type { ApprovalsService } from '../src/modules/iam/approvals/approvals.service';
import type { WithdrawalProcessor } from '../src/modules/withdrawals/withdrawal-processor';
import {
  closeTestDatabase,
  DEV_OPERATOR_ID,
  requireDevSeed,
  testConfig,
  testDatabase,
  uniqueId,
} from './db-harness';
import { must } from './must';
import {
  actor,
  approve,
  liveReview,
  liveWithdrawalReview,
  matchedDeposit,
  pendingWithdrawal,
  reject,
  reviewsOfDeposit,
  risk,
  supersede,
  timeout,
} from './risk-fixtures';

jest.setTimeout(60_000);

const db = testDatabase();
const audit = new AuditService();
const status = new StatusService(audit);
const depositKicks: string[] = [];
const withdrawalKicks: string[] = [];
const apply = new RiskApplyService(
  db,
  status,
  audit,
  risk,
  { kick: (id: string) => depositKicks.push(id) } as unknown as DepositProcessor,
  { kick: (id: string) => withdrawalKicks.push(id) } as unknown as WithdrawalProcessor,
  testConfig(),
);
const resolve = new ResolveService(
  db,
  status,
  audit,
  undefined as unknown as CreditingService,
  { kick: () => undefined } as unknown as DepositProcessor,
  testConfig(),
  { isRequired: () => Promise.resolve(false) } as unknown as ApprovalsService,
  risk,
);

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
const historyCount = async (txnId: string) =>
  Number(
    (
      await sql<{
        n: string;
      }>`select count(*) as n from stp.status_history where txn_id = ${txnId}::uuid`.execute(db)
    ).rows[0]?.n,
  );
const withdrawalStatus = async (id: string) =>
  must(
    (
      await sql<{ status: string }>`
        select status from stp.withdrawal_transaction where withdrawal_id = ${id}::uuid`.execute(db)
    ).rows[0],
  ).status;

/** The apply step looks at the whole table, so the test reads back only what concerns its own item. */
const applyAll = () => apply.runOnce();

describe('applying risk decisions to deposits', () => {
  it('REJECTED moves a PROCESSING deposit to WAITING_CONFIRM / RISK_REJECTED, with the reason noted', async () => {
    const txnId = await matchedDeposit();
    await sql`update risk.risk_review set status = 'REJECTED', decided_at = now(), decision_source = 'VENDOR',
                decision_reason = 'sanctions list' where review_id = ${(await liveReview(txnId)).review_id}::uuid`.execute(
      db,
    );
    await applyAll();
    expect(await depositOf(txnId)).toEqual({
      status: 'WAITING_CONFIRM',
      wc_reason: 'RISK_REJECTED',
    });
    const note = await sql<{ note: string | null }>`
      select note from stp.status_history where txn_id = ${txnId}::uuid and to_status = 'WAITING_CONFIRM'`.execute(
      db,
    );
    expect(note.rows[0]?.note).toContain('sanctions list');
    const events = await sql<{ n: string }>`
      select count(*) as n from audit.event_log where event_type = 'RISK_DECISION_APPLIED' and object_id = ${txnId}`.execute(
      db,
    );
    expect(Number(events.rows[0]?.n)).toBe(1);
  });

  it('TIMEOUT moves it to WAITING_CONFIRM / RISK_TIMEOUT', async () => {
    const txnId = await matchedDeposit();
    await timeout((await liveReview(txnId)).review_id);
    await applyAll();
    expect(await depositOf(txnId)).toEqual({
      status: 'WAITING_CONFIRM',
      wc_reason: 'RISK_TIMEOUT',
    });
  });

  it('a late approval brings WC/RISK_TIMEOUT back to PROCESSING, and asks for crediting', async () => {
    const txnId = await matchedDeposit();
    const review = await liveReview(txnId);
    await timeout(review.review_id);
    await applyAll();
    await approve(review.review_id);
    await applyAll();
    expect(await depositOf(txnId)).toEqual({ status: 'PROCESSING', wc_reason: null });
    expect(depositKicks).toContain(txnId);
  });

  it('does not bring it back when the instruction changed in the meantime', async () => {
    const txnId = await matchedDeposit();
    const review = await liveReview(txnId);
    await timeout(review.review_id);
    await applyAll();
    await sql`update stp.deposit_transaction set amount = 999 where txn_id = ${txnId}::uuid`.execute(
      db,
    );
    await approve(review.review_id);
    await applyAll();
    expect(await depositOf(txnId)).toEqual({
      status: 'WAITING_CONFIRM',
      wc_reason: 'RISK_TIMEOUT',
    });
  });

  it('asks for crediting a PROCESSING deposit whose review is APPROVED, once', async () => {
    const txnId = await matchedDeposit();
    await approve((await liveReview(txnId)).review_id);
    depositKicks.length = 0;
    await applyAll();
    expect(depositKicks.filter((id) => id === txnId)).toHaveLength(1);
    expect((await depositOf(txnId)).status).toBe('PROCESSING');
  });

  it('is idempotent: a second run changes nothing', async () => {
    const txnId = await matchedDeposit();
    await reject((await liveReview(txnId)).review_id);
    await applyAll();
    const rows = await historyCount(txnId);
    await applyAll();
    expect(await historyCount(txnId)).toBe(rows);
    expect(await depositOf(txnId)).toEqual({
      status: 'WAITING_CONFIRM',
      wc_reason: 'RISK_REJECTED',
    });
  });
});

describe('ensuring a review exists', () => {
  it('opens one for a matched deposit that has none', async () => {
    const txnId = await matchedDeposit();
    await supersede((await liveReview(txnId)).review_id);
    await applyAll();
    const live = (await reviewsOfDeposit(txnId)).filter((r) => r.status === 'SENT');
    expect(live).toHaveLength(1);
  });

  it('never opens another for an instruction the risk party rejected, before or after it is applied', async () => {
    const txnId = await matchedDeposit();
    await reject((await liveReview(txnId)).review_id);
    await applyAll();
    await applyAll();
    expect((await reviewsOfDeposit(txnId)).map((r) => r.status)).toEqual(['REJECTED']);
  });

  it('opens one for a PENDING withdrawal that has none', async () => {
    const id = await pendingWithdrawal();
    await supersede((await liveWithdrawalReview(id)).review_id);
    await applyAll();
    expect((await liveWithdrawalReview(id)).status).toBe('SENT');
  });
});

describe('withdrawals', () => {
  it('stay PENDING when the review is REJECTED or TIMEOUT, and are sent only when APPROVED', async () => {
    const rejected = await pendingWithdrawal();
    await reject((await liveWithdrawalReview(rejected)).review_id);
    const timedOut = await pendingWithdrawal();
    await timeout((await liveWithdrawalReview(timedOut)).review_id);
    const approved = await pendingWithdrawal();
    await approve((await liveWithdrawalReview(approved)).review_id);
    withdrawalKicks.length = 0;
    await applyAll();
    expect(await withdrawalStatus(rejected)).toBe('PENDING');
    expect(await withdrawalStatus(timedOut)).toBe('PENDING');
    expect(withdrawalKicks).toContain(approved);
    expect(withdrawalKicks).not.toContain(rejected);
    expect(withdrawalKicks).not.toContain(timedOut);
  });
});

describe('what an operator cannot do under a risk reason', () => {
  async function waitingWith(reason: 'RISK_REJECTED' | 'RISK_TIMEOUT'): Promise<string> {
    const txnId = await matchedDeposit();
    const review = await liveReview(txnId);
    if (reason === 'RISK_REJECTED') await reject(review.review_id);
    else await timeout(review.review_id);
    await applyAll();
    expect((await depositOf(txnId)).wc_reason).toBe(reason);
    return txnId;
  }

  it.each(['RISK_REJECTED', 'RISK_TIMEOUT'] as const)(
    'refuses a re-match under %s',
    async (reason) => {
      const txnId = await waitingWith(reason);
      await expect(
        resolve.rematch(txnId, { userId: DEV_OPERATOR_ID, requestId: uniqueId('rm') }),
      ).rejects.toMatchObject({
        status: 409,
        code: 'RISK_REVIEW_DECIDES',
      });
      expect((await depositOf(txnId)).wc_reason).toBe(reason);
    },
  );

  it.each(['RISK_REJECTED', 'RISK_TIMEOUT'] as const)(
    'refuses a retry of the credit under %s',
    async (reason) => {
      const txnId = await waitingWith(reason);
      await expect(
        resolve.retryCredit(
          txnId,
          { userId: DEV_OPERATOR_ID, requestId: uniqueId('rc') },
          { resend: false },
        ),
      ).rejects.toMatchObject({ code: 'NOT_A_ROOROO_FAILURE' });
    },
  );

  it('still lets an operator mark it failed', async () => {
    const txnId = await waitingWith('RISK_REJECTED');
    await resolve.markFailed(txnId, 'the risk party refused it', actor());
    expect((await depositOf(txnId)).status).toBe('FAILED');
  });
});
