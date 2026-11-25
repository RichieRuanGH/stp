import { randomUUID } from 'node:crypto';
import { CONSOLE_SOURCE, MANUAL_CHANNEL } from '@stp/shared';
import { sql } from 'kysely';
import { AuditService } from '../src/common/audit/audit.service';
import { withTx } from '../src/common/db/with-tx';
import { ManualAdaptor } from '../src/modules/raw/adaptors/manual.adaptor';
import { IntakeService } from '../src/modules/raw/intake.service';
import { RawMessageService } from '../src/modules/raw/raw-message.service';
import { RiskReviewService } from '../src/modules/risk-core/risk-review.service';
import { MatchEngineService } from '../src/modules/stp/match-engine.service';
import { StatusService } from '../src/modules/stp/status.service';
import {
  createTestCustomer,
  createTestWhitelistEntry,
  DEV_OPERATOR_ID,
  entryAccountOf,
  senderOf,
  testDatabase,
  uniqueBankAccount,
  uniqueId,
} from './db-harness';
import { must } from './must';
import { insertWithdrawalRow } from './withdrawal-fixtures';

/**
 * Fixtures shared by the risk review's integration tests: a matched deposit with its SENT review,
 * a pending withdrawal with its review, and helpers that move a review the way the risk party,
 * the timeout job or a local release would — straight in SQL, so a test about one rule does not
 * depend on the code that normally does the moving.
 */
const db = testDatabase();
const audit = new AuditService();
export const risk = new RiskReviewService();
const intake = new IntakeService(new RawMessageService(audit), audit, [new ManualAdaptor()]);
const engine = new MatchEngineService(db, new StatusService(audit), audit, risk);
export const actor = () => ({ userId: DEV_OPERATOR_ID, requestId: uniqueId('op') });

/** A deposit matched to a customer with a ledger: PROCESSING, with a SENT review opened by the engine. */
export async function matchedDeposit(amount = '250.50'): Promise<string> {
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
    amount,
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

export interface ReviewRow {
  review_id: string;
  status: string;
  request_no: string;
  payload_hash: string;
  previous_review_id: string | null;
  decision_source: string | null;
}

export const reviewsOfDeposit = (txnId: string) =>
  sql<ReviewRow>`
    select review_id, status, request_no, payload_hash, previous_review_id, decision_source
      from risk.risk_review where deposit_txn_id = ${txnId}::uuid order by created_at, review_id`
    .execute(db)
    .then((r) => r.rows);

export const reviewsOfWithdrawal = (id: string) =>
  sql<ReviewRow>`
    select review_id, status, request_no, payload_hash, previous_review_id, decision_source
      from risk.risk_review where withdrawal_id = ${id}::uuid order by created_at, review_id`
    .execute(db)
    .then((r) => r.rows);

/** The newest review that is not SUPERSEDED. */
export async function liveReview(txnId: string): Promise<ReviewRow> {
  const rows = (await reviewsOfDeposit(txnId)).filter((r) => r.status !== 'SUPERSEDED');
  const last = rows[rows.length - 1];
  if (!last) throw new Error('no live review');
  return last;
}

export async function liveWithdrawalReview(id: string): Promise<ReviewRow> {
  const rows = (await reviewsOfWithdrawal(id)).filter((r) => r.status !== 'SUPERSEDED');
  const last = rows[rows.length - 1];
  if (!last) throw new Error('no live review');
  return last;
}

export const approve = (reviewId: string) =>
  sql`update risk.risk_review set status = 'APPROVED', decided_at = now(),
        decision_source = 'VENDOR', vendor_ref = 'ref' where review_id = ${reviewId}::uuid`.execute(
    db,
  );
export const reject = (reviewId: string) =>
  sql`update risk.risk_review set status = 'REJECTED', decided_at = now(),
        decision_source = 'VENDOR' where review_id = ${reviewId}::uuid`.execute(db);
export const timeout = (reviewId: string) =>
  sql`update risk.risk_review set status = 'TIMEOUT' where review_id = ${reviewId}::uuid`.execute(
    db,
  );
export const supersede = (reviewId: string) =>
  sql`update risk.risk_review set status = 'SUPERSEDED' where review_id = ${reviewId}::uuid`.execute(
    db,
  );

/** A PENDING withdrawal with a SENT review (fixture rows carry none of their own). */
export async function pendingWithdrawal(): Promise<string> {
  const { customerId } = await createTestCustomer();
  const id = await insertWithdrawalRow(customerId, { risk: 'none' });
  await withTx(db, (tx) => risk.open(tx, { kind: 'WITHDRAWAL', withdrawalId: id }));
  return id;
}

/** What the risk party writes into the decision inbox. */
export async function vendorDecides(
  requestNo: string,
  decision: 'APPROVED' | 'REJECTED',
  payloadHash: string,
  over: { vendorRef?: string; eventId?: string } = {},
): Promise<number> {
  const r = await sql<{ inbox_id: string }>`
    insert into risk.review_decision_inbox
      (request_no, decision, reason, vendor_ref, payload_hash, vendor_event_id)
    values (${requestNo}, ${decision}, ${decision === 'REJECTED' ? 'not acceptable' : null},
            ${over.vendorRef ?? (decision === 'APPROVED' ? 'vendor-ref' : null)}, ${payloadHash},
            ${over.eventId ?? uniqueId('evt')})
    returning inbox_id`.execute(db);
  return Number(r.rows[0]?.inbox_id);
}

export async function inboxRow(id: number) {
  const r = await sql<{
    processing_state: string;
    result: string | null;
    review_id: string | null;
  }>`select processing_state, result, review_id from risk.review_decision_inbox where inbox_id = ${id}`.execute(
    db,
  );
  return must(r.rows[0]);
}

/** A review row written straight in, for states the real flow cannot reach in one step. */
export async function insertReviewRow(o: {
  depositTxnId?: string;
  status?: 'SENT' | 'APPROVED' | 'REJECTED' | 'TIMEOUT' | 'SUPERSEDED';
  decisionSource?: 'VENDOR' | 'LOCAL_APPROVAL';
  expiresIn?: string;
}): Promise<{ reviewId: string; requestNo: string; depositTxnId: string }> {
  const reviewId = randomUUID();
  const requestNo = uniqueId('req');
  const depositTxnId = o.depositTxnId ?? randomUUID();
  const status = o.status ?? 'SENT';
  const decided = status === 'APPROVED' || status === 'REJECTED';
  const source = decided ? (o.decisionSource ?? 'VENDOR') : null;
  await sql`
    insert into risk.risk_review
      (review_id, request_no, deposit_txn_id, direction, customer_id, ledger_provider, ledger_cpty_org,
       ledger_cpty_account, currency, amount, external_transaction_id, payload, payload_hash, status,
       decided_at, decision_source, vendor_ref, approval_request_id, decision_reason, expires_at, created_by)
    values (${reviewId}::uuid, ${requestNo}, ${depositTxnId}::uuid, 'CREDIT', ${randomUUID()}::uuid,
            'P', 'ORG', 'ACC', 'USD', 10, ${uniqueId('ext')}, '{}'::jsonb, ${'a'.repeat(64)}, ${status},
            ${decided ? sql`now()` : null}, ${source},
            ${status === 'APPROVED' && source === 'VENDOR' ? 'ref' : null},
            ${status === 'APPROVED' && source === 'LOCAL_APPROVAL' ? randomUUID() : null}::uuid,
            ${status === 'APPROVED' && source === 'LOCAL_APPROVAL' ? 'local release' : null},
            now() + ${o.expiresIn ?? '15 minutes'}::interval, ${DEV_OPERATOR_ID}::uuid)`.execute(
    db,
  );
  return { reviewId, requestNo, depositTxnId };
}

/** Parks a PROCESSING deposit in WAITING_CONFIRM under a risk reason, through the real state machine. */
export async function stopDepositOnRisk(
  txnId: string,
  reason: 'RISK_REJECTED' | 'RISK_TIMEOUT',
): Promise<void> {
  await withTx(db, (tx) =>
    new StatusService(audit).transition(tx, {
      txnId,
      from: 'PROCESSING',
      to: 'WAITING_CONFIRM',
      reason,
      actor: actor(),
    }),
  );
}
