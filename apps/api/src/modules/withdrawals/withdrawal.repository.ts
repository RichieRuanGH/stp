import { riskStateCondition, type RiskState } from '../risk-core/risk-state-filter';
import { sql, type Selectable } from 'kysely';
import type { Queryable, Tx } from '../../common/db/db';
import type { StpWithdrawalTransaction } from '../../common/db/types';
import { escapeLike } from '../deposits/escape-like';
import { normalizeDecimal } from './withdrawal-amounts';
import type { WithdrawalResponse } from './withdrawal-response';

/** An order with the names the console shows beside it. */
export interface WithdrawalRow extends Selectable<StpWithdrawalTransaction> {
  readonly customer_name: string;
  readonly entered_by_name: string;
  readonly resolved_by_name: string | null;
}

/** The order query every read starts from. */
export const withdrawalQuery = (q: Queryable) =>
  q
    .selectFrom('stp.withdrawal_transaction as w')
    .innerJoin('customer.customer as c', 'c.customer_id', 'w.customer_id')
    .innerJoin('iam.user_account as e', 'e.user_id', 'w.entered_by')
    .leftJoin('iam.user_account as r', 'r.user_id', 'w.resolved_by')
    .selectAll('w')
    .select([
      'c.customer_name',
      'e.display_name as entered_by_name',
      'r.display_name as resolved_by_name',
    ]);

export function findWithdrawalById(q: Queryable, id: string): Promise<WithdrawalRow | undefined> {
  return withdrawalQuery(q).where('w.withdrawal_id', '=', id).executeTakeFirst() as Promise<
    WithdrawalRow | undefined
  >;
}

export function findWithdrawalByKey(q: Queryable, key: string): Promise<WithdrawalRow | undefined> {
  return withdrawalQuery(q).where('w.idempotency_key', '=', key).executeTakeFirst() as Promise<
    WithdrawalRow | undefined
  >;
}

/** The request waiting for a second person under this key, if any. */
export async function findPendingRequestByKey(q: Queryable, key: string): Promise<string | null> {
  const r = await sql<{ request_id: string }>`
    select request_id from iam.approval_request
     where request_type = 'WITHDRAWAL_ENTRY' and status = 'PENDING'
       and proposed_data ->> 'event_id' = ${key}`.execute(q);
  return r.rows[0]?.request_id ?? null;
}

/** Whether a withdrawal or a deposit already uses this transaction id, in any letter case. */
export async function transactionIdTaken(q: Queryable, id: string): Promise<boolean> {
  const r = await sql<{ taken: boolean }>`
    select exists (select 1 from stp.withdrawal_transaction where lower(external_transaction_id) = lower(${id}))
        or exists (select 1 from stp.deposit_transaction where lower(provider_txn_id) = lower(${id})) as taken`.execute(
    q,
  );
  return r.rows[0]?.taken === true;
}

export interface NewWithdrawal {
  readonly withdrawalId: string;
  readonly externalTransactionId: string;
  readonly idempotencyKey: string;
  readonly customerId: string;
  readonly ledger: {
    readonly provider: string;
    readonly cptyOrg: string;
    readonly cptyAccount: string;
  };
  readonly currency: string;
  readonly amount: string;
  readonly note: string | null;
  readonly roorooAvailable: string;
  readonly reservedAmount: string;
  readonly checkedAt: Date;
  /** The entry as submitted, kept as evidence. */
  readonly requestBody: Record<string, unknown>;
  readonly enteredBy: string;
  readonly approvalRequestId: string | null;
  readonly approvedBy: string | null;
}

/** Stores an order as PENDING with its first history row. */
export async function insertWithdrawal(tx: Tx, w: NewWithdrawal): Promise<void> {
  await tx
    .insertInto('stp.withdrawal_transaction')
    .values({
      withdrawal_id: w.withdrawalId,
      external_transaction_id: w.externalTransactionId,
      idempotency_key: w.idempotencyKey,
      customer_id: w.customerId,
      ledger_provider: w.ledger.provider,
      ledger_cpty_org: w.ledger.cptyOrg,
      ledger_cpty_account: w.ledger.cptyAccount,
      currency: w.currency,
      amount: w.amount,
      note: w.note,
      status: 'PENDING',
      rooroo_available: w.roorooAvailable,
      reserved_amount: w.reservedAmount,
      checked_at: w.checkedAt,
      request_body: JSON.stringify(w.requestBody),
      entered_by: w.enteredBy,
      approval_request_id: w.approvalRequestId,
      approved_by: w.approvedBy,
    })
    .execute();
  await addHistory(tx, w.withdrawalId, null, 'PENDING', w.enteredBy, null);
}

export async function addHistory(
  tx: Tx,
  withdrawalId: string,
  from: string | null,
  to: string,
  changedBy: string,
  reason: string | null,
): Promise<void> {
  await tx
    .insertInto('stp.withdrawal_status_history')
    .values({
      withdrawal_id: withdrawalId,
      from_status: from,
      to_status: to,
      changed_by: changedBy,
      reason,
    })
    .execute();
}

const iso = (d: Date | string) => (d instanceof Date ? d : new Date(d)).toISOString();

export function toWithdrawalResponse(r: WithdrawalRow): WithdrawalResponse {
  const decimal = (v: string | null) => (v === null ? null : normalizeDecimal(String(v)));
  return {
    withdrawalId: r.withdrawal_id,
    externalTransactionId: r.external_transaction_id,
    customerId: r.customer_id,
    customerName: r.customer_name,
    currency: r.currency,
    amount: normalizeDecimal(String(r.amount)),
    note: r.note,
    status: r.status as WithdrawalResponse['status'],
    failureReason: r.failure_reason,
    roorooTransactionId: r.rooroo_transaction_id,
    balanceAfter: decimal(r.balance_after),
    availableAfter: decimal(r.available_after),
    roorooAvailableAtEntry: normalizeDecimal(String(r.rooroo_available)),
    reservedAtEntry: normalizeDecimal(String(r.reserved_amount)),
    checkedAt: iso(r.checked_at),
    enteredByName: r.entered_by_name,
    resolvedByName: r.resolved_by_name,
    resolvedAt: r.resolved_at ? iso(r.resolved_at) : null,
    resolutionNote: r.resolution_note,
    createdAt: iso(r.created_at),
    updatedAt: iso(r.updated_at),
  };
}

// ---- sending -------------------------------------------------------------------------------

/** An order taken for sending. `attempt` is the number of this attempt, starting at 1. */
export interface ClaimedWithdrawal {
  readonly withdrawalId: string;
  readonly externalTransactionId: string;
  readonly ledger: {
    readonly provider: string;
    readonly cptyOrg: string;
    readonly cptyAccount: string;
  };
  readonly currency: string;
  readonly amount: string;
  readonly attempt: number;
}

/**
 * Takes PENDING orders for sending: marks them PROCESSING and counts the attempt, in the caller's
 * transaction, which must then commit BEFORE anything is sent. `FOR UPDATE SKIP LOCKED` makes two
 * runs take disjoint work; a row already taken is no longer PENDING when the other looks.
 *
 * One order by id (just entered, the operator is looking at it), or the ones left PENDING for more
 * than `staleSeconds` (a process stopped between storing and sending).
 */
export async function claimPending(
  tx: Tx,
  o: { onlyId?: string; staleSeconds: number; limit: number; changedBy: string },
): Promise<ClaimedWithdrawal[]> {
  const rows = await sql<{
    withdrawal_id: string;
    external_transaction_id: string;
    ledger_provider: string;
    ledger_cpty_org: string;
    ledger_cpty_account: string;
    currency: string;
    amount: string;
    attempt_count: number;
  }>`
    select withdrawal_id, external_transaction_id, ledger_provider, ledger_cpty_org,
           ledger_cpty_account, currency, amount::text as amount, attempt_count
      from stp.withdrawal_transaction
     where status = 'PENDING'
       -- The risk gate: sent only on an approval of exactly this order.
       and exists (
         select 1 from risk.risk_review r
          where r.withdrawal_id = stp.withdrawal_transaction.withdrawal_id
            and r.status = 'APPROVED'
            and r.direction = 'DEBIT'
            and r.customer_id = stp.withdrawal_transaction.customer_id
            and r.currency = stp.withdrawal_transaction.currency
            and r.amount = stp.withdrawal_transaction.amount
            and r.external_transaction_id = stp.withdrawal_transaction.external_transaction_id
            and r.ledger_provider = stp.withdrawal_transaction.ledger_provider
            and r.ledger_cpty_org = stp.withdrawal_transaction.ledger_cpty_org
            and r.ledger_cpty_account = stp.withdrawal_transaction.ledger_cpty_account)
       and ((${o.onlyId ?? null}::uuid is not null and withdrawal_id = ${o.onlyId ?? null}::uuid)
         or (${o.onlyId ?? null}::uuid is null
             and created_at < now() - make_interval(secs => ${o.staleSeconds})))
     order by created_at
     limit ${o.limit}
       for update skip locked`.execute(tx);
  const claimed: ClaimedWithdrawal[] = [];
  for (const r of rows.rows) {
    const attempt = r.attempt_count + 1;
    await tx
      .updateTable('stp.withdrawal_transaction')
      .set({ status: 'PROCESSING', attempt_count: attempt })
      .where('withdrawal_id', '=', r.withdrawal_id)
      .execute();
    await addHistory(tx, r.withdrawal_id, 'PENDING', 'PROCESSING', o.changedBy, null);
    claimed.push({
      withdrawalId: r.withdrawal_id,
      externalTransactionId: r.external_transaction_id,
      ledger: {
        provider: r.ledger_provider,
        cptyOrg: r.ledger_cpty_org,
        cptyAccount: r.ledger_cpty_account,
      },
      currency: r.currency,
      amount: normalizeDecimal(r.amount),
      attempt,
    });
  }
  return claimed;
}

/** Writes every call the client made for one attempt. Append-only. */
export async function insertCalls(
  tx: Tx,
  withdrawalId: string,
  attempt: number,
  calls: readonly {
    endpoint: string;
    request: unknown;
    response: unknown;
    httpStatus: number | null;
    result: 'SUCCESS' | 'RETRYABLE' | 'FATAL';
    error: string | null;
    calledAt: Date;
    durationMs: number;
  }[],
): Promise<void> {
  for (const c of calls) {
    await tx
      .insertInto('stp.withdrawal_rooroo_call')
      .values({
        withdrawal_id: withdrawalId,
        attempt_no: attempt,
        endpoint: c.endpoint,
        request_body: JSON.stringify(c.request),
        response_body:
          c.response === null || c.response === undefined ? null : JSON.stringify(c.response),
        http_status: c.httpStatus,
        result: c.result,
        error_message: c.error,
        called_at: c.calledAt,
        duration_ms: c.durationMs,
      })
      .execute();
  }
}

/**
 * Moves a PROCESSING order to its outcome. Returns false when it was no longer PROCESSING (nothing
 * is written then), so a late answer can never overwrite a decision.
 */
export async function settleProcessing(
  tx: Tx,
  withdrawalId: string,
  to:
    | {
        status: 'DONE';
        roorooTransactionId: string | null;
        balanceAfter: string | null;
        availableAfter: string | null;
      }
    | { status: 'FAILED' | 'NEEDS_REVIEW'; reason: string },
  changedBy: string,
): Promise<boolean> {
  const updated = await tx
    .updateTable('stp.withdrawal_transaction')
    .set(
      to.status === 'DONE'
        ? {
            status: 'DONE',
            failure_reason: null,
            rooroo_transaction_id: to.roorooTransactionId,
            balance_after: to.balanceAfter,
            available_after: to.availableAfter,
          }
        : { status: to.status, failure_reason: to.reason },
    )
    .where('withdrawal_id', '=', withdrawalId)
    .where('status', '=', 'PROCESSING')
    .returning('withdrawal_id')
    .executeTakeFirst();
  if (!updated) return false;
  await addHistory(
    tx,
    withdrawalId,
    'PROCESSING',
    to.status,
    changedBy,
    to.status === 'DONE' ? null : to.reason,
  );
  return true;
}

/** A PROCESSING order whose attempt began long ago and never recorded an answer. */
export interface StuckWithdrawal {
  readonly withdrawalId: string;
  readonly externalTransactionId: string;
  readonly ledger: { readonly provider: string; readonly cptyOrg: string; readonly cptyAccount: string };
  readonly currency: string;
  readonly amount: string;
  readonly attempt: number;
  /** When the attempt was claimed: where a search of Integral's events starts. */
  readonly startedAt: Date;
}

/**
 * PROCESSING orders whose attempt began over `leaseMinutes` ago with no answer recorded, with what
 * is needed to look each up on Integral. Changes nothing: the caller reads Integral for each and
 * then settles it in a transaction of its own (`settleProcessing` writes only to an order that is
 * still PROCESSING), so no lock is held while Integral is being read.
 */
export async function lockStuck(tx: Tx, leaseMinutes: number): Promise<StuckWithdrawal[]> {
  const r = await sql<{
    withdrawal_id: string;
    external_transaction_id: string;
    ledger_provider: string;
    ledger_cpty_org: string;
    ledger_cpty_account: string;
    currency: string;
    amount: string;
    attempt_count: number;
    updated_at: Date;
  }>`
    select withdrawal_id, external_transaction_id, ledger_provider, ledger_cpty_org,
           ledger_cpty_account, currency, amount, attempt_count, updated_at
      from stp.withdrawal_transaction
     where status = 'PROCESSING' and updated_at < now() - make_interval(mins => ${leaseMinutes})
       for update skip locked`.execute(tx);
  return r.rows.map((x) => ({
    withdrawalId: x.withdrawal_id,
    externalTransactionId: x.external_transaction_id,
    ledger: {
      provider: x.ledger_provider,
      cptyOrg: x.ledger_cpty_org,
      cptyAccount: x.ledger_cpty_account,
    },
    currency: x.currency,
    amount: x.amount,
    attempt: Number(x.attempt_count),
    startedAt: x.updated_at,
  }));
}

// ---- reading and resolving -----------------------------------------------------------------

export interface WithdrawalFilter {
  readonly status?: string | undefined;
  readonly customerId?: string | undefined;
  readonly search?: string | undefined;
  readonly riskState?: RiskState | undefined;
  readonly limit: number;
  readonly offset: number;
}

export async function listWithdrawals(
  q: Queryable,
  f: WithdrawalFilter,
): Promise<{ rows: WithdrawalRow[]; total: number }> {
  const term = f.search?.trim() ? `%${escapeLike(f.search.trim())}%` : null;
  const conditions = [sql<boolean>`true`];
  if (f.status) conditions.push(sql<boolean>`w.status = ${f.status}`);
  if (f.customerId) conditions.push(sql<boolean>`w.customer_id = ${f.customerId}::uuid`);
  if (f.riskState) conditions.push(riskStateCondition('WITHDRAWAL', sql.ref('w.withdrawal_id'), f.riskState));
  if (term) {
    conditions.push(
      sql<boolean>`(w.external_transaction_id ilike ${term} or c.customer_name ilike ${term})`,
    );
  }
  const where = sql<boolean>`${sql.join(conditions, sql` and `)}`;

  const rows = (await withdrawalQuery(q)
    .where(where)
    .orderBy('w.created_at', 'desc')
    .orderBy('w.withdrawal_id', 'desc')
    .limit(f.limit)
    .offset(f.offset)
    .execute()) as WithdrawalRow[];
  const counted = await q
    .selectFrom('stp.withdrawal_transaction as w')
    .innerJoin('customer.customer as c', 'c.customer_id', 'w.customer_id')
    .select(sql<string>`count(*)`.as('n'))
    .where(where)
    .executeTakeFirstOrThrow();
  return { rows, total: Number(counted.n) };
}

export async function historyOf(q: Queryable, withdrawalId: string) {
  return q
    .selectFrom('stp.withdrawal_status_history as h')
    .innerJoin('iam.user_account as u', 'u.user_id', 'h.changed_by')
    .select(['h.from_status', 'h.to_status', 'u.display_name', 'h.reason', 'h.changed_at'])
    .where('h.withdrawal_id', '=', withdrawalId)
    .orderBy('h.history_id')
    .execute();
}

export async function callsOf(q: Queryable, withdrawalId: string) {
  return q
    .selectFrom('stp.withdrawal_rooroo_call')
    .select(['attempt_no', 'result', 'http_status', 'error_message', 'duration_ms', 'called_at'])
    .where('withdrawal_id', '=', withdrawalId)
    .orderBy('call_id')
    .execute();
}

/**
 * Closes a NEEDS_REVIEW order as DONE (debited) or FAILED (not debited). One conditional update:
 * of two people resolving at once, only one finds it still NEEDS_REVIEW.
 */
export async function resolveReview(
  tx: Tx,
  o: {
    withdrawalId: string;
    outcome: 'DEBITED' | 'NOT_DEBITED';
    note: string;
    roorooTransactionId: string | null;
    resolvedBy: string;
  },
): Promise<boolean> {
  const debited = o.outcome === 'DEBITED';
  const updated = await tx
    .updateTable('stp.withdrawal_transaction')
    .set({
      status: debited ? 'DONE' : 'FAILED',
      failure_reason: debited ? null : `Confirmed not debited: ${o.note}`,
      ...(debited && o.roorooTransactionId ? { rooroo_transaction_id: o.roorooTransactionId } : {}),
      resolved_by: o.resolvedBy,
      resolved_at: new Date(),
      resolution_note: o.note,
    })
    .where('withdrawal_id', '=', o.withdrawalId)
    .where('status', '=', 'NEEDS_REVIEW')
    .returning('withdrawal_id')
    .executeTakeFirst();
  if (!updated) return false;
  await addHistory(
    tx,
    o.withdrawalId,
    'NEEDS_REVIEW',
    debited ? 'DONE' : 'FAILED',
    o.resolvedBy,
    o.note,
  );
  return true;
}

/**
 * What a cancellation needs to know about an order, locked: its status and what the risk review
 * said last (the newest review that is not superseded).
 */
export async function lockForCancel(
  tx: Tx,
  withdrawalId: string,
): Promise<{ status: string; reviewStatus: string | null } | null> {
  const { rows } = await sql<{ status: string; review_status: string | null }>`
    select w.status,
           (select r.status from risk.risk_review r
             where r.withdrawal_id = w.withdrawal_id and r.status <> 'SUPERSEDED'
             order by r.created_at desc, r.review_id desc limit 1) as review_status
      from stp.withdrawal_transaction w
     where w.withdrawal_id = ${withdrawalId}::uuid
       for update of w`.execute(tx);
  const r = rows[0];
  return r ? { status: r.status, reviewStatus: r.review_status } : null;
}

/**
 * PENDING -> FAILED by a person, before anything was sent. The database requires the person to
 * hold WITHDRAWAL_RESOLVE, a reason, and the same resolution fields a manual closing carries.
 */
export async function cancelPendingOrder(
  tx: Tx,
  withdrawalId: string,
  by: string,
  failureReason: string,
  note: string,
): Promise<void> {
  await sql`
    update stp.withdrawal_transaction
       set status = 'FAILED', failure_reason = ${failureReason}, resolved_by = ${by}::uuid,
           resolved_at = now(), resolution_note = ${note}
     where withdrawal_id = ${withdrawalId}::uuid and status = 'PENDING'`.execute(tx);
}
