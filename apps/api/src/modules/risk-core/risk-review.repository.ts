import { sql } from 'kysely';
import type { Queryable, Tx } from '../../common/db/db';
import { canonicalAmount, type ReviewInstruction } from './risk-hash';

/** What a review is about: a deposit to credit or a withdrawal to debit. */
export type ReviewSubject =
  | { readonly kind: 'DEPOSIT'; readonly txnId: string }
  | { readonly kind: 'WITHDRAWAL'; readonly withdrawalId: string };

export const subjectId = (s: ReviewSubject): string =>
  s.kind === 'DEPOSIT' ? s.txnId : s.withdrawalId;

export type ReviewStatus = 'SENT' | 'APPROVED' | 'REJECTED' | 'TIMEOUT' | 'SUPERSEDED';

/** A review as the open/supersede rules need to see it. */
export interface ReviewRow {
  readonly reviewId: string;
  readonly requestNo: string;
  readonly status: ReviewStatus;
  readonly direction: 'CREDIT' | 'DEBIT';
  readonly customerId: string;
  readonly ledgerProvider: string;
  readonly ledgerCptyOrg: string;
  readonly ledgerCptyAccount: string;
  readonly currency: string;
  readonly amount: string;
  readonly externalTransactionId: string;
}

/** The instruction of the live item, with the extra facts that go to the risk party but not into the hash. */
export interface LoadedSubject {
  readonly instruction: ReviewInstruction;
  readonly extras: Record<string, unknown>;
}

export interface RiskPolicyRow {
  readonly enabled: boolean;
  readonly timeoutMinutesDeposit: number;
  readonly timeoutMinutesWithdrawal: number;
  readonly reReviewEnabled: boolean;
  readonly overrideMinTimeouts: number;
  readonly completionAckOverdueMinutes: number;
}

export async function readPolicy(q: Queryable): Promise<RiskPolicyRow> {
  const { rows } = await sql<{
    enabled: boolean;
    timeout_minutes_deposit: number;
    timeout_minutes_withdrawal: number;
    re_review_enabled: boolean;
    override_min_timeouts: number;
    completion_ack_overdue_minutes: number;
  }>`select enabled, timeout_minutes_deposit, timeout_minutes_withdrawal, re_review_enabled,
            override_min_timeouts, completion_ack_overdue_minutes
       from risk.risk_policy where policy_id = 1`.execute(q);
  const r = rows[0];
  if (!r) throw new Error('risk.risk_policy has no row; the migration seeds it');
  return {
    enabled: r.enabled,
    timeoutMinutesDeposit: r.timeout_minutes_deposit,
    timeoutMinutesWithdrawal: r.timeout_minutes_withdrawal,
    reReviewEnabled: r.re_review_enabled,
    overrideMinTimeouts: r.override_min_timeouts,
    completionAckOverdueMinutes: r.completion_ack_overdue_minutes,
  };
}

/**
 * The live instruction for a subject, or null when it cannot be reviewed yet: the deposit has no
 * customer, or the customer has no complete RooRooEx ledger. (Crediting refuses such a deposit
 * before sending anything, so nothing needs approving.)
 */
export async function loadInstruction(
  q: Queryable,
  s: ReviewSubject,
): Promise<LoadedSubject | null> {
  if (s.kind === 'DEPOSIT') {
    const { rows } = await sql<{
      txn_id: string;
      provider_txn_id: string;
      currency: string;
      amount: string;
      customer_id: string | null;
      ledger_provider: string | null;
      ledger_cpty_org: string | null;
      ledger_cpty_account: string | null;
      channel_code: string;
      rail: string;
      occurred_at: Date;
      network: string | null;
      tx_hash: string | null;
      memo_tag: string | null;
      reference: string | null;
      sender_account_name: string | null;
      sender_account_number: string | null;
      sender_institution_code: string | null;
      sender_address: string | null;
      receiving_account: string | null;
      receiving_address: string | null;
    }>`select d.txn_id, d.provider_txn_id, d.currency, d.amount::text as amount, d.customer_id,
              c.ledger_provider, c.ledger_cpty_org, c.ledger_cpty_account,
              d.channel_code, d.rail, d.occurred_at, d.network, d.tx_hash, d.memo_tag, d.reference,
              d.sender_account_name, d.sender_account_number, d.sender_institution_code,
              d.sender_address, d.receiving_account, d.receiving_address
         from stp.deposit_transaction d
         left join customer.customer c on c.customer_id = d.customer_id
        where d.txn_id = ${s.txnId}::uuid`.execute(q);
    const r = rows[0];
    if (
      !r ||
      !r.customer_id ||
      !r.ledger_provider ||
      !r.ledger_cpty_org ||
      !r.ledger_cpty_account
    ) {
      return null;
    }
    return {
      instruction: {
        direction: 'CREDIT',
        subjectType: 'DEPOSIT',
        subjectId: r.txn_id,
        externalTransactionId: r.provider_txn_id,
        currency: r.currency,
        amount: canonicalAmount(r.amount),
        customerId: r.customer_id,
        ledgerProvider: r.ledger_provider,
        ledgerCptyOrg: r.ledger_cpty_org,
        ledgerCptyAccount: r.ledger_cpty_account,
      },
      extras: {
        channel: r.channel_code,
        rail: r.rail,
        occurredAt: r.occurred_at.toISOString(),
        network: r.network,
        txHash: r.tx_hash,
        memoTag: r.memo_tag,
        reference: r.reference,
        sender: {
          accountName: r.sender_account_name,
          accountNumber: r.sender_account_number,
          institutionCode: r.sender_institution_code,
          address: r.sender_address,
        },
        receiving: { account: r.receiving_account, address: r.receiving_address },
      },
    };
  }

  const { rows } = await sql<{
    withdrawal_id: string;
    external_transaction_id: string;
    currency: string;
    amount: string;
    customer_id: string;
    ledger_provider: string;
    ledger_cpty_org: string;
    ledger_cpty_account: string;
    note: string | null;
    entered_by: string;
    approved_by: string | null;
  }>`select withdrawal_id, external_transaction_id, currency, amount::text as amount, customer_id,
            ledger_provider, ledger_cpty_org, ledger_cpty_account, note, entered_by, approved_by
       from stp.withdrawal_transaction where withdrawal_id = ${s.withdrawalId}::uuid`.execute(q);
  const r = rows[0];
  if (!r) return null;
  return {
    instruction: {
      direction: 'DEBIT',
      subjectType: 'WITHDRAWAL',
      subjectId: r.withdrawal_id,
      externalTransactionId: r.external_transaction_id,
      currency: r.currency,
      amount: canonicalAmount(r.amount),
      customerId: r.customer_id,
      ledgerProvider: r.ledger_provider,
      ledgerCptyOrg: r.ledger_cpty_org,
      ledgerCptyAccount: r.ledger_cpty_account,
    },
    extras: { note: r.note, enteredBy: r.entered_by, approvedBy: r.approved_by },
  };
}

/** Every review of a subject, newest first, locked: two callers cannot open at once. */
export async function listReviewsLocked(
  tx: Tx,
  s: ReviewSubject,
  /** False for a read that changes nothing (a screen asking what can be done): it must not hold rows. */
  lock = true,
): Promise<ReviewRow[]> {
  const { rows } = await sql<{
    review_id: string;
    request_no: string;
    status: ReviewStatus;
    direction: 'CREDIT' | 'DEBIT';
    customer_id: string;
    ledger_provider: string;
    ledger_cpty_org: string;
    ledger_cpty_account: string;
    currency: string;
    amount: string;
    external_transaction_id: string;
  }>`select review_id, request_no, status, direction, customer_id, ledger_provider, ledger_cpty_org,
            ledger_cpty_account, currency, amount::text as amount, external_transaction_id
       from risk.risk_review
      where ${s.kind === 'DEPOSIT' ? sql`deposit_txn_id = ${s.txnId}::uuid` : sql`withdrawal_id = ${s.withdrawalId}::uuid`}
      order by created_at desc, review_id desc
      ${lock ? sql`for update` : sql``}`.execute(tx);
  return rows.map((r) => ({
    reviewId: r.review_id,
    requestNo: r.request_no,
    status: r.status,
    direction: r.direction,
    customerId: r.customer_id,
    ledgerProvider: r.ledger_provider,
    ledgerCptyOrg: r.ledger_cpty_org,
    ledgerCptyAccount: r.ledger_cpty_account,
    currency: r.currency,
    amount: r.amount,
    externalTransactionId: r.external_transaction_id,
  }));
}

/** Whether a stored review asks for exactly this instruction. */
export function sameInstruction(r: ReviewRow, i: ReviewInstruction): boolean {
  return (
    r.direction === i.direction &&
    r.customerId === i.customerId &&
    r.ledgerProvider === i.ledgerProvider &&
    r.ledgerCptyOrg === i.ledgerCptyOrg &&
    r.ledgerCptyAccount === i.ledgerCptyAccount &&
    r.currency === i.currency &&
    canonicalAmount(r.amount) === canonicalAmount(i.amount) &&
    r.externalTransactionId === i.externalTransactionId
  );
}

export async function supersede(tx: Tx, reviewIds: readonly string[]): Promise<void> {
  if (reviewIds.length === 0) return;
  await sql`update risk.risk_review set status = 'SUPERSEDED'
             where review_id in (${sql.join(reviewIds.map((id) => sql`${id}::uuid`))})`.execute(tx);
}

export interface NewReview {
  readonly reviewId: string;
  readonly requestNo: string;
  readonly subject: ReviewSubject;
  readonly instruction: ReviewInstruction;
  readonly payload: Record<string, unknown>;
  readonly payloadHash: string;
  readonly previousReviewId: string | null;
  readonly timeoutMinutes: number;
  readonly createdBy: string;
}

export async function insertReview(tx: Tx, r: NewReview): Promise<void> {
  const i = r.instruction;
  await sql`
    insert into risk.risk_review
      (review_id, request_no, deposit_txn_id, withdrawal_id, direction, customer_id, ledger_provider,
       ledger_cpty_org, ledger_cpty_account, currency, amount, external_transaction_id, payload,
       payload_hash, status, previous_review_id, expires_at, created_by)
    values (${r.reviewId}::uuid, ${r.requestNo},
            ${r.subject.kind === 'DEPOSIT' ? r.subject.txnId : null}::uuid,
            ${r.subject.kind === 'WITHDRAWAL' ? r.subject.withdrawalId : null}::uuid,
            ${i.direction}, ${i.customerId}::uuid, ${i.ledgerProvider}, ${i.ledgerCptyOrg},
            ${i.ledgerCptyAccount}, ${i.currency}, ${i.amount}::numeric, ${i.externalTransactionId},
            ${JSON.stringify(r.payload)}::jsonb, ${r.payloadHash}, 'SENT',
            ${r.previousReviewId}::uuid, now() + make_interval(mins => ${r.timeoutMinutes}),
            ${r.createdBy}::uuid)`.execute(tx);
}

/** Timed-out → approved by a local release. The database trigger decides whether it may. */
export async function approveLocally(
  tx: Tx,
  input: { reviewId: string; approvalRequestId: string; reason: string },
): Promise<boolean> {
  const { rows } = await sql<{ review_id: string }>`
    update risk.risk_review
       set status = 'APPROVED', decided_at = now(), decision_source = 'LOCAL_APPROVAL',
           approval_request_id = ${input.approvalRequestId}::uuid, decision_reason = ${input.reason}
     where review_id = ${input.reviewId}::uuid and status = 'TIMEOUT'
    returning review_id`.execute(tx);
  return rows.length === 1;
}

/** A review found by the request number the risk party quotes. */
export interface ReviewByRequestNo extends ReviewRow {
  readonly payloadHash: string;
  readonly decisionSource: 'VENDOR' | 'LOCAL_APPROVAL' | null;
  readonly subject: ReviewSubject;
}

/** Locks the review so two answers for it are applied one after the other. */
export async function findReviewByRequestNoLocked(
  tx: Tx,
  requestNo: string,
): Promise<ReviewByRequestNo | null> {
  const { rows } = await sql<{
    review_id: string;
    request_no: string;
    status: ReviewStatus;
    direction: 'CREDIT' | 'DEBIT';
    customer_id: string;
    ledger_provider: string;
    ledger_cpty_org: string;
    ledger_cpty_account: string;
    currency: string;
    amount: string;
    external_transaction_id: string;
    payload_hash: string;
    decision_source: 'VENDOR' | 'LOCAL_APPROVAL' | null;
    deposit_txn_id: string | null;
    withdrawal_id: string | null;
  }>`select review_id, request_no, status, direction, customer_id, ledger_provider, ledger_cpty_org,
            ledger_cpty_account, currency, amount::text as amount, external_transaction_id,
            payload_hash, decision_source, deposit_txn_id, withdrawal_id
       from risk.risk_review where request_no = ${requestNo} for update`.execute(tx);
  const r = rows[0];
  if (!r) return null;
  return {
    reviewId: r.review_id,
    requestNo: r.request_no,
    status: r.status,
    direction: r.direction,
    customerId: r.customer_id,
    ledgerProvider: r.ledger_provider,
    ledgerCptyOrg: r.ledger_cpty_org,
    ledgerCptyAccount: r.ledger_cpty_account,
    currency: r.currency,
    amount: r.amount,
    externalTransactionId: r.external_transaction_id,
    payloadHash: r.payload_hash,
    decisionSource: r.decision_source,
    subject: r.deposit_txn_id
      ? { kind: 'DEPOSIT', txnId: r.deposit_txn_id }
      : { kind: 'WITHDRAWAL', withdrawalId: r.withdrawal_id as string },
  };
}

/**
 * Whether the item can still be decided: a deposit that is not DONE or FAILED, a withdrawal that is
 * still PENDING (once it is anything else it was released or closed already).
 */
export async function subjectIsOpen(q: Queryable, s: ReviewSubject): Promise<boolean> {
  if (s.kind === 'DEPOSIT') {
    const { rows } = await sql<{ status: string }>`
      select status from stp.deposit_transaction where txn_id = ${s.txnId}::uuid`.execute(q);
    const status = rows[0]?.status;
    return status === 'NEW' || status === 'PROCESSING' || status === 'WAITING_CONFIRM';
  }
  const { rows } = await sql<{ status: string }>`
    select status from stp.withdrawal_transaction where withdrawal_id = ${s.withdrawalId}::uuid`.execute(
    q,
  );
  return rows[0]?.status === 'PENDING';
}
