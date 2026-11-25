import { randomUUID } from 'node:crypto';
import { CONSOLE_SOURCE, MANUAL_CHANNEL } from '@stp/shared';
import { sql } from 'kysely';
import { AuditService } from '../src/common/audit/audit.service';
import { withTx } from '../src/common/db/with-tx';
import { RiskReviewService } from '../src/modules/risk-core/risk-review.service';
import { ManualAdaptor } from '../src/modules/raw/adaptors/manual.adaptor';
import { IntakeService } from '../src/modules/raw/intake.service';
import { RawMessageService } from '../src/modules/raw/raw-message.service';
import { lockCreditCandidates } from '../src/modules/stp/crediting.repository';
import { claimDeposits } from '../src/modules/stp/match-engine.repository';
import { MatchEngineService } from '../src/modules/stp/match-engine.service';
import { StatusService } from '../src/modules/stp/status.service';
import { claimPending } from '../src/modules/withdrawals/withdrawal.repository';
import {
  closeTestDatabase,
  createTestCustomer,
  createTestWhitelistEntry,
  DEV_OPERATOR_ID,
  entryAccountOf,
  requireDevSeed,
  senderOf,
  testDatabase,
  uniqueBankAccount,
  uniqueId,
} from './db-harness';
import { must } from './must';

jest.setTimeout(60_000);

const db = testDatabase();
const audit = new AuditService();
const status = new StatusService(audit);
const risk = new RiskReviewService();
const intake = new IntakeService(new RawMessageService(audit), audit, [new ManualAdaptor()]);
const engine = new MatchEngineService(db, status, audit, risk);
const actor = () => ({ userId: DEV_OPERATOR_ID, requestId: uniqueId('op') });

beforeAll(async () => {
  await requireDevSeed();
});

afterAll(async () => {
  await closeTestDatabase();
});

/** A deposit matched to a customer with a ledger: PROCESSING, with a SENT review opened by the engine. */
async function matchedDeposit(): Promise<string> {
  const account = uniqueBankAccount();
  const customer = await createTestCustomer({
    ledger: { provider: 'TESTPROV', cptyOrg: 'ROOROO', cptyAccount: uniqueId('le') },
  });
  await createTestWhitelistEntry({
    customerId: customer.customerId,
    entryType: 'FIAT_ACCOUNT',
    currency: 'AUD',
    ...entryAccountOf(account),
  });
  const payload = {
    rail: 'FIAT',
    transactionId: uniqueId('risk'),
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
      actor(),
    ),
  );
  if (result.outcome !== 'CONVERTED') throw new Error(`expected CONVERTED, got ${result.outcome}`);
  await engine.runOnce(uniqueId('match'), { batchSize: 1, onlyTxnId: result.txnId });
  return result.txnId;
}

const reviewsOf = (txnId: string) =>
  sql<{ review_id: string; status: string; request_no: string; previous_review_id: string | null }>`
    select review_id, status, request_no, previous_review_id from risk.risk_review
     where deposit_txn_id = ${txnId}::uuid order by created_at, review_id`
    .execute(db)
    .then((r) => r.rows);

const liveReview = async (txnId: string) => {
  const rows = (await reviewsOf(txnId)).filter((r) => r.status !== 'SUPERSEDED');
  const last = rows[rows.length - 1];
  if (!last) throw new Error('no live review');
  return last;
};

const approve = (reviewId: string) =>
  sql`update risk.risk_review set status = 'APPROVED', decided_at = now(),
        decision_source = 'VENDOR', vendor_ref = 'ref' where review_id = ${reviewId}::uuid`.execute(
    db,
  );
const reject = (reviewId: string) =>
  sql`update risk.risk_review set status = 'REJECTED', decided_at = now(),
        decision_source = 'VENDOR' where review_id = ${reviewId}::uuid`.execute(db);
const timeout = (reviewId: string) =>
  sql`update risk.risk_review set status = 'TIMEOUT' where review_id = ${reviewId}::uuid`.execute(
    db,
  );
const supersede = (reviewId: string) =>
  sql`update risk.risk_review set status = 'SUPERSEDED' where review_id = ${reviewId}::uuid`.execute(
    db,
  );

const claimable = async (txnId: string): Promise<boolean> =>
  (await withTx(db, (tx) => lockCreditCandidates(tx, 50, txnId))).length === 1;

/** A review for the deposit's customer and ledger, with one instruction column changed, already APPROVED. */
async function approvedLookalike(txnId: string, change: string): Promise<void> {
  const d = await sql<{
    customer_id: string;
    provider_txn_id: string;
    currency: string;
    amount: string;
    ledger_provider: string;
    ledger_cpty_org: string;
    ledger_cpty_account: string;
  }>`select d.customer_id, d.provider_txn_id, d.currency, d.amount::text, c.ledger_provider,
            c.ledger_cpty_org, c.ledger_cpty_account
       from stp.deposit_transaction d join customer.customer c using (customer_id)
      where d.txn_id = ${txnId}::uuid`.execute(db);
  const r = must(d.rows[0]);
  const v = {
    customer: change === 'customer' ? randomUUID() : r.customer_id,
    currency: change === 'currency' ? 'USD' : r.currency,
    amount: change === 'amount' ? '251' : r.amount,
    org: change === 'ledger' ? 'OTHERORG' : r.ledger_cpty_org,
    external: change === 'external' ? uniqueId('other') : r.provider_txn_id,
  };
  await sql`
    insert into risk.risk_review
      (review_id, request_no, deposit_txn_id, direction, customer_id, ledger_provider, ledger_cpty_org,
       ledger_cpty_account, currency, amount, external_transaction_id, payload, payload_hash, status,
       decided_at, decision_source, vendor_ref, expires_at, created_by)
    values (${randomUUID()}::uuid, ${uniqueId('req')}, ${txnId}::uuid, 'CREDIT', ${v.customer}::uuid,
            ${r.ledger_provider}, ${v.org}, ${r.ledger_cpty_account}, ${v.currency}, ${v.amount}::numeric,
            ${v.external}, '{}'::jsonb, ${'b'.repeat(64)}, 'APPROVED', now(), 'VENDOR', 'ref',
            now() + interval '15 minutes', ${DEV_OPERATOR_ID}::uuid)`.execute(db);
}

describe('crediting gate (lockCreditCandidates)', () => {
  it('opens exactly one SENT review when the engine matches a deposit, and does not credit it yet', async () => {
    const txnId = await matchedDeposit();
    const reviews = await reviewsOf(txnId);
    expect(reviews.map((r) => r.status)).toEqual(['SENT']);
    expect(await claimable(txnId)).toBe(false);
  });

  it('releases the deposit once its review is APPROVED', async () => {
    const txnId = await matchedDeposit();
    await approve((await liveReview(txnId)).review_id);
    expect(await claimable(txnId)).toBe(true);
  });

  it('does not release a deposit whose review is SENT, REJECTED, TIMEOUT or SUPERSEDED', async () => {
    const txnId = await matchedDeposit();
    const id = (await liveReview(txnId)).review_id;
    expect(await claimable(txnId)).toBe(false); // SENT
    await timeout(id);
    expect(await claimable(txnId)).toBe(false);
    const other = await matchedDeposit();
    const otherId = (await liveReview(other)).review_id;
    await reject(otherId);
    expect(await claimable(other)).toBe(false);
    const third = await matchedDeposit();
    await supersede((await liveReview(third)).review_id);
    expect(await claimable(third)).toBe(false);
  });

  it.each(['amount', 'currency', 'customer', 'ledger', 'external'])(
    'does not release a deposit on an approval for a different %s',
    async (change) => {
      const txnId = await matchedDeposit();
      await supersede((await liveReview(txnId)).review_id);
      await approvedLookalike(txnId, change);
      expect(await claimable(txnId)).toBe(false);
    },
  );

  it('stops releasing a deposit whose amount changed after approval, and open() then asks again', async () => {
    const txnId = await matchedDeposit();
    const first = await liveReview(txnId);
    await approve(first.review_id);
    expect(await claimable(txnId)).toBe(true);

    await sql`update stp.deposit_transaction set amount = 251 where txn_id = ${txnId}::uuid`.execute(
      db,
    );
    expect(await claimable(txnId)).toBe(false);

    const reopened = await withTx(db, (tx) => risk.open(tx, { kind: 'DEPOSIT', txnId }));
    expect(reopened.opened).toBe(true);
    const reviews = await reviewsOf(txnId);
    expect(reviews.find((r) => r.review_id === first.review_id)?.status).toBe('SUPERSEDED');
    expect(reviews.filter((r) => r.status === 'SENT')).toHaveLength(1);
  });

  it('keeps the approval of an unchanged instruction when open() runs again, as a retry does', async () => {
    const txnId = await matchedDeposit();
    const first = await liveReview(txnId);
    await approve(first.review_id);
    const again = await withTx(db, (tx) => risk.open(tx, { kind: 'DEPOSIT', txnId }));
    expect(again).toEqual({
      reviewId: first.review_id,
      requestNo: first.request_no,
      opened: false,
    });
    expect(await claimable(txnId)).toBe(true);
  });
});

describe('open()', () => {
  it('does not reopen a REJECTED or TIMEOUT review of the same instruction on its own', async () => {
    const rejected = await matchedDeposit();
    await reject((await liveReview(rejected)).review_id);
    const r1 = await withTx(db, (tx) => risk.open(tx, { kind: 'DEPOSIT', txnId: rejected }));
    expect(r1.opened).toBe(false);

    const timedOut = await matchedDeposit();
    await timeout((await liveReview(timedOut)).review_id);
    const r2 = await withTx(db, (tx) => risk.open(tx, { kind: 'DEPOSIT', txnId: timedOut }));
    expect(r2.opened).toBe(false);
    expect((await reviewsOf(timedOut)).map((r) => r.status)).toEqual(['TIMEOUT']);
  });

  it('opens a new review on an explicit re-review, linking and superseding the timed-out one', async () => {
    const txnId = await matchedDeposit();
    const old = await liveReview(txnId);
    await timeout(old.review_id);
    const r = await withTx(db, (tx) =>
      risk.open(
        tx,
        { kind: 'DEPOSIT', txnId },
        { resubmit: { note: 'try again', userId: DEV_OPERATOR_ID } },
      ),
    );
    expect(r.opened).toBe(true);
    const reviews = await reviewsOf(txnId);
    expect(reviews.find((x) => x.review_id === old.review_id)?.status).toBe('SUPERSEDED');
    const fresh = reviews.find((x) => x.review_id === r.reviewId);
    expect(fresh?.status).toBe('SENT');
    expect(fresh?.previous_review_id).toBe(old.review_id);
  });

  it('keeps a REJECTED review as evidence when it is re-reviewed', async () => {
    const txnId = await matchedDeposit();
    const old = await liveReview(txnId);
    await reject(old.review_id);
    await withTx(db, (tx) =>
      risk.open(
        tx,
        { kind: 'DEPOSIT', txnId },
        { resubmit: { note: 'again', userId: DEV_OPERATOR_ID } },
      ),
    );
    const reviews = await reviewsOf(txnId);
    expect(reviews.find((x) => x.review_id === old.review_id)?.status).toBe('REJECTED');
    expect(reviews.filter((x) => x.status === 'SENT')).toHaveLength(1);
  });
});

describe('reclaim by the match engine (claimDeposits)', () => {
  const claimed = (txnId: string) =>
    withTx(db, (tx) =>
      claimDeposits(tx, { batchSize: 50, leaseMinutes: 15, onlyTxnId: txnId }),
    ).then((rows) => rows.length);
  const age = (txnId: string) =>
    sql`update stp.deposit_transaction set claimed_at = now() - interval '2 hours'
         where txn_id = ${txnId}::uuid`.execute(db);

  it('does not take back a matched deposit that has a review, however stale its lease', async () => {
    const txnId = await matchedDeposit();
    await age(txnId);
    expect(await claimed(txnId)).toBe(0); // SENT
    await reject((await liveReview(txnId)).review_id);
    expect(await claimed(txnId)).toBe(0); // REJECTED, not yet applied: must not be re-matched
  });

  it('still takes back a stale deposit that has no live review (the exclusion is only for reviewed ones)', async () => {
    const txnId = await matchedDeposit();
    await supersede((await liveReview(txnId)).review_id);
    await age(txnId);
    expect(await claimed(txnId)).toBe(1);
  });
});

describe('sending gate for withdrawals (claimPending)', () => {
  async function pendingWithdrawal(): Promise<string> {
    const { customerId } = await createTestCustomer();
    const id = randomUUID();
    await sql`
      insert into stp.withdrawal_transaction
        (withdrawal_id, external_transaction_id, idempotency_key, customer_id, ledger_provider,
         ledger_cpty_org, ledger_cpty_account, currency, amount, status, rooroo_available,
         reserved_amount, checked_at, request_body, entered_by)
      select ${id}::uuid, ${uniqueId('wd')}, ${uniqueId('key')}, c.customer_id, c.ledger_provider,
             c.ledger_cpty_org, c.ledger_cpty_account, 'USD', 10, 'PENDING', 100, 0, now(),
             '{"a":1}'::jsonb, ${DEV_OPERATOR_ID}::uuid
        from customer.customer c where c.customer_id = ${customerId}::uuid`.execute(db);
    await withTx(db, (tx) => risk.open(tx, { kind: 'WITHDRAWAL', withdrawalId: id }));
    return id;
  }
  const live = (id: string) =>
    sql<{ review_id: string; status: string }>`
      select review_id, status from risk.risk_review where withdrawal_id = ${id}::uuid
         and status <> 'SUPERSEDED'`
      .execute(db)
      .then((r) => must(r.rows[0]));
  const claim = (id: string) =>
    withTx(db, (tx) =>
      claimPending(tx, { onlyId: id, staleSeconds: 0, limit: 5, changedBy: DEV_OPERATOR_ID }),
    );

  it('does not claim a PENDING withdrawal until its review is APPROVED', async () => {
    const id = await pendingWithdrawal();
    expect((await live(id)).status).toBe('SENT');
    expect(await claim(id)).toHaveLength(0);
    await approve((await live(id)).review_id);
    expect(await claim(id)).toHaveLength(1);
  });

  it('does not claim it on a REJECTED or TIMEOUT review', async () => {
    const a = await pendingWithdrawal();
    await reject((await live(a)).review_id);
    expect(await claim(a)).toHaveLength(0);
    const b = await pendingWithdrawal();
    await timeout((await live(b)).review_id);
    expect(await claim(b)).toHaveLength(0);
  });
});
