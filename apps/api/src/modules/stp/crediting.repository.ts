import { sql } from 'kysely';
import type { CallRecord, Ledger } from '@stp/rooroo-ex-client';
import type { Queryable, Tx } from '../../common/db/db';
import { SYSTEM_USER_ID } from '../../common/db/db';

/**
 * The SQL behind crediting (上分).
 *
 * The rule everything here serves: **a credit is never sent twice unless the earlier attempt was
 * refused outright.** `retry_count` on the deposit counts attempts STARTED — it is raised and
 * committed before anything is sent — and the `CREATE_DEPOSIT` rows in `stp.rooroo_call_log`
 * count attempts FINISHED. While the two agree and every finished attempt was FATAL (refused,
 * or never sent), another attempt is safe. Any other combination means money may have moved,
 * and the deposit goes to an operator instead.
 */

/** A matched deposit that may be credited now. */
export interface CreditCandidate {
  readonly txnId: string;
  /** Attempts started so far; this attempt will be number `retryCount + 1`. */
  readonly retryCount: number;
  readonly currency: string;
  readonly amount: string;
  /** The ledger key copied onto the deposit at match time: `provider/cptyOrg/cptyAccount`. */
  /** The customer's RooRooEx account, or null for a customer that has none. */
  readonly ledger: Ledger | null;
  readonly providerTxnId: string;
}

/**
 * Locks up to `limit` deposits that may be credited, for this transaction.
 *
 * PROCESSING with a customer is "matched, not yet credited". The two count conditions are the
 * rule above. `SKIP LOCKED` lets an overlapping run move on instead of waiting; what keeps two
 * runs from crediting one deposit is that the claim raises `retry_count` before committing, so
 * the deposit no longer qualifies for anyone else.
 */
export async function lockCreditCandidates(
  tx: Tx,
  limit: number,
  onlyTxnId?: string,
  /**
   * Send again although the last attempt's outcome is unknown. Only an operator's explicit
   * "send again" passes it. Safe against a double credit because the external transaction id is
   * the same: Integral refuses a repeat as a duplicate instead of booking it twice.
   */
  allowUnknown = false,
): Promise<readonly CreditCandidate[]> {
  // Optionally just one deposit: a manual entry is credited the moment it is matched.
  const only = onlyTxnId ? sql`and d.txn_id = ${onlyTxnId}` : sql``;
  const unknownBlocks = allowUnknown
    ? sql``
    : sql`and coalesce((
            select l.result from stp.rooroo_call_log l
            where l.txn_id = d.txn_id and l.call_type = 'CREATE_DEPOSIT'
            order by l.call_id desc limit 1), '') <> 'RETRYABLE'`;
  const { rows } = await sql<{
    txn_id: string;
    retry_count: number;
    currency: string;
    amount: string;
    ledger_provider: string | null;
    ledger_cpty_org: string | null;
    ledger_cpty_account: string | null;
    provider_txn_id: string;
  }>`
    select d.txn_id, d.retry_count, d.currency, d.amount, d.provider_txn_id,
           c.ledger_provider, c.ledger_cpty_org, c.ledger_cpty_account
    from stp.deposit_transaction d
    join customer.customer c on c.customer_id = d.customer_id
    where d.status = 'PROCESSING'
      and d.customer_id is not null
      -- The risk gate: nothing is sent without an approval of exactly this instruction. A customer
      -- with no complete ledger cannot be reviewed, and crediting refuses such a deposit before
      -- sending anything, so it passes through to that refusal.
      and (
        c.ledger_provider is null or c.ledger_cpty_org is null or c.ledger_cpty_account is null
        or exists (
          select 1 from risk.risk_review r
          where r.deposit_txn_id = d.txn_id
            and r.status = 'APPROVED'
            and r.direction = 'CREDIT'
            and r.customer_id = d.customer_id
            and r.currency = d.currency
            and r.amount = d.amount
            and r.external_transaction_id = d.provider_txn_id
            and r.ledger_provider = c.ledger_provider
            and r.ledger_cpty_org = c.ledger_cpty_org
            and r.ledger_cpty_account = c.ledger_cpty_account))
      and d.retry_count = (
        select count(*) from stp.rooroo_call_log l
        where l.txn_id = d.txn_id and l.call_type = 'CREATE_DEPOSIT')
      and not exists (
        select 1 from stp.rooroo_call_log l
        where l.txn_id = d.txn_id and l.call_type = 'CREATE_DEPOSIT'
          and l.result = 'SUCCESS')
      ${unknownBlocks}
      ${only}
    order by d.created_at
    limit ${limit}
    for update of d skip locked
  `.execute(tx);

  return rows.map((r) => ({
    txnId: r.txn_id,
    retryCount: Number(r.retry_count),
    currency: r.currency,
    amount: r.amount,
    ledger:
      r.ledger_provider && r.ledger_cpty_org && r.ledger_cpty_account
        ? {
            provider: r.ledger_provider,
            cptyOrg: r.ledger_cpty_org,
            cptyAccount: r.ledger_cpty_account,
          }
        : null,
    providerTxnId: r.provider_txn_id,
  }));
}

/**
 * Records that attempt `retryCount + 1` has started, and renews the lease.
 *
 * Committed before the transfer is sent. A crash after this leaves a deposit whose started count
 * is ahead of its finished count: proof that a transfer may have gone out, which is what makes
 * `lockStuckDeposits` hand it to an operator rather than credit it again.
 */
export async function markAttemptStarted(
  tx: Tx,
  txnId: string,
  retryCount: number,
): Promise<number> {
  const row = await tx
    .updateTable('stp.deposit_transaction')
    .set({ retry_count: retryCount + 1, claimed_at: new Date() })
    .where('txn_id', '=', txnId)
    .where('status', '=', 'PROCESSING')
    .where('retry_count', '=', retryCount)
    .returning('retry_count')
    .executeTakeFirst();
  if (!row) throw new Error(`deposit ${txnId} changed while it was being claimed for crediting`);
  return Number(row.retry_count);
}

/** Why a PROCESSING deposit is not safe to credit, and must go to an operator. */
export interface StuckDeposit {
  readonly txnId: string;
  readonly kind: 'CREDITED' | 'UNKNOWN' | 'ABANDONED';
  /** Integral's external transaction id of the attempt in question, when one was logged. */
  readonly externalTransactionId: string | null;
  readonly attempt: number;
  /**
   * What is needed to look the credit up on Integral and, if it is there, to book it. The external
   * transaction id of every attempt is the deposit's own `providerTxnId`, so it is known even for an
   * attempt that never logged anything.
   */
  readonly providerTxnId: string;
  readonly currency: string;
  readonly amount: string;
  /** The customer's RooRooEx account, or null for a customer that has none. */
  readonly ledger: Ledger | null;
  /** When the attempt was claimed: where a search of Integral's events starts. */
  readonly claimedAt: Date | null;
}

/**
 * Locks matched deposits that may NOT be credited and are not being worked on:
 *   - CREDITED: an earlier attempt succeeded (e.g. a re-match after an unconfirmed credit);
 *   - UNKNOWN: an earlier attempt's outcome is unknown;
 *   - ABANDONED: an attempt started and never finished, and its lease has run out.
 */
export async function lockStuckDeposits(
  tx: Tx,
  opts: { limit: number; leaseMinutes: number },
): Promise<readonly StuckDeposit[]> {
  const { rows } = await sql<{
    txn_id: string;
    retry_count: number;
    credited: boolean;
    unknown: boolean;
    abandoned: boolean;
    last_external_id: string | null;
    provider_txn_id: string;
    currency: string;
    amount: string;
    claimed_at: Date | null;
    ledger_provider: string | null;
    ledger_cpty_org: string | null;
    ledger_cpty_account: string | null;
  }>`
    select d.txn_id, d.retry_count, s.credited, s.unknown,
           d.provider_txn_id, d.currency, d.amount, d.claimed_at,
           cu.ledger_provider, cu.ledger_cpty_org, cu.ledger_cpty_account,
           (d.retry_count > s.finished
            and d.claimed_at < now() - make_interval(mins => ${opts.leaseMinutes})) as abandoned,
           s.last_external_id
    from stp.deposit_transaction d
    join customer.customer cu on cu.customer_id = d.customer_id
    cross join lateral (
      select count(*) as finished,
             bool_or(l.result = 'SUCCESS') is true as credited,
             -- Unknown only while the LATEST attempt is: a later, definite refusal settles it.
             (array_agg(l.result order by l.call_id desc))[1] = 'RETRYABLE' as unknown,
             (array_agg(l.idempotency_key order by l.call_id desc))[1] as last_external_id
      from stp.rooroo_call_log l
      where l.txn_id = d.txn_id and l.call_type = 'CREATE_DEPOSIT'
    ) s
    where d.status = 'PROCESSING'
      and d.customer_id is not null
      and (s.credited or s.unknown
           or (d.retry_count > s.finished
               and d.claimed_at < now() - make_interval(mins => ${opts.leaseMinutes})))
    order by d.created_at
    limit ${opts.limit}
    for update of d skip locked
  `.execute(tx);

  return rows.map((r) => ({
    txnId: r.txn_id,
    kind: r.credited ? 'CREDITED' : r.unknown ? 'UNKNOWN' : 'ABANDONED',
    externalTransactionId: r.last_external_id,
    attempt: Number(r.retry_count),
    providerTxnId: r.provider_txn_id,
    currency: r.currency,
    amount: r.amount,
    ledger:
      r.ledger_provider && r.ledger_cpty_org && r.ledger_cpty_account
        ? {
            provider: r.ledger_provider,
            cptyOrg: r.ledger_cpty_org,
            cptyAccount: r.ledger_cpty_account,
          }
        : null,
    claimedAt: r.claimed_at,
  }));
}

/**
 * Locks one deposit and says whether it is still PROCESSING. The sweep reads Integral between
 * choosing a deposit and settling it, with no lock held, so it asks again before it writes.
 */
export async function lockStillProcessing(tx: Tx, txnId: string): Promise<boolean> {
  const row = await tx
    .selectFrom('stp.deposit_transaction')
    .select('txn_id')
    .where('txn_id', '=', txnId)
    .where('status', '=', 'PROCESSING')
    .forUpdate()
    .executeTakeFirst();
  return row !== undefined;
}

/**
 * The attempt number for the next `QUERY_DEPOSIT` call of a deposit. A manual confirmation writes
 * its own `QUERY_DEPOSIT` row the same way, so the two never collide on `uq_call_attempt`.
 */
export async function nextQueryAttempt(tx: Tx, txnId: string): Promise<number> {
  const { count } = await tx
    .selectFrom('stp.rooroo_call_log')
    .select((eb) => eb.fn.countAll<string>().as('count'))
    .where('txn_id', '=', txnId)
    .where('call_type', '=', 'QUERY_DEPOSIT')
    .executeTakeFirstOrThrow();
  return Number(count) + 1;
}

/** Whether RooRooEx accepted a credit for this deposit. Money has moved if so. */
export async function hasSuccessfulCredit(q: Queryable, txnId: string): Promise<boolean> {
  const row = await q
    .selectFrom('stp.rooroo_call_log')
    .select('call_id')
    .where('txn_id', '=', txnId)
    .where('call_type', '=', 'CREATE_DEPOSIT')
    .where('result', '=', 'SUCCESS')
    .executeTakeFirst();
  return row !== undefined;
}

/** One `stp.rooroo_call_log` row for one call the client made. Returns its `call_id`. */
export async function insertCallLog(
  tx: Tx,
  input: {
    txnId: string;
    callType: 'CREATE_DEPOSIT' | 'CONFIRM_DEPOSIT' | 'QUERY_DEPOSIT';
    attempt: number;
    externalTransactionId: string;
    call: CallRecord;
  },
): Promise<string> {
  const { call } = input;
  const row = await tx
    .insertInto('stp.rooroo_call_log')
    .values({
      txn_id: input.txnId,
      call_type: input.callType,
      attempt_no: input.attempt,
      idempotency_key: input.externalTransactionId,
      requested_by: SYSTEM_USER_ID,
      request_body: JSON.stringify(call.request),
      response_body:
        call.response === null || call.response === undefined
          ? null
          : JSON.stringify(call.response),
      http_status: call.httpStatus,
      result: call.result,
      // `ck_call_error`: an error message exactly when the call did not succeed.
      error_message: call.result === 'SUCCESS' ? null : (call.error ?? 'failed'),
      called_at: call.calledAt,
      duration_ms: Math.max(0, Math.round(call.durationMs)),
    })
    .returning('call_id')
    .executeTakeFirstOrThrow();
  return String(row.call_id);
}

/**
 * A "not sent" attempt, logged as a FATAL `CREATE_DEPOSIT` so the started and finished counts
 * stay equal. Nothing reached RooRooEx, so a later attempt is safe — which is what FATAL means
 * to `lockCreditCandidates`.
 */
export async function insertNotSentCall(
  tx: Tx,
  input: {
    txnId: string;
    attempt: number;
    externalTransactionId: string | null;
    reason: string;
    request: Record<string, unknown>;
  },
): Promise<void> {
  await tx
    .insertInto('stp.rooroo_call_log')
    .values({
      txn_id: input.txnId,
      call_type: 'CREATE_DEPOSIT',
      attempt_no: input.attempt,
      idempotency_key: input.externalTransactionId ?? `not-sent-${input.txnId}-${input.attempt}`,
      requested_by: SYSTEM_USER_ID,
      request_body: JSON.stringify(input.request),
      response_body: null,
      http_status: null,
      result: 'FATAL',
      error_message: `Not sent: ${input.reason}`,
      duration_ms: 0,
    })
    .execute();
}

/**
 * The call-log row that stands for an operator's own check on Integral: they looked the credit
 * up there and typed its transaction id in. It is the evidence a manual confirmation points at
 * (`stp.check_match` wants a SUCCESS call of the kind the record's source names).
 */
export async function insertManualQueryCall(
  tx: Tx,
  input: {
    txnId: string;
    operatorId: string;
    externalTransactionId: string;
    rooRooTransactionId: string;
  },
): Promise<string> {
  const { count } = await tx
    .selectFrom('stp.rooroo_call_log')
    .select((eb) => eb.fn.countAll<string>().as('count'))
    .where('txn_id', '=', input.txnId)
    .where('call_type', '=', 'QUERY_DEPOSIT')
    .executeTakeFirstOrThrow();
  const row = await tx
    .insertInto('stp.rooroo_call_log')
    .values({
      txn_id: input.txnId,
      call_type: 'QUERY_DEPOSIT',
      attempt_no: Number(count) + 1,
      idempotency_key: input.externalTransactionId,
      requested_by: input.operatorId,
      request_body: JSON.stringify({
        manual: true,
        externalTransactionId: input.externalTransactionId,
      }),
      response_body: JSON.stringify({
        manual: true,
        transactionId: input.rooRooTransactionId,
        note: 'Entered by an operator after checking Integral; nothing was sent.',
      }),
      http_status: null,
      result: 'SUCCESS',
      error_message: null,
      duration_ms: 0,
    })
    .returning('call_id')
    .executeTakeFirstOrThrow();
  return String(row.call_id);
}

/** The RooRoo record a credit's answer gave. Returns `rooroo_record_id`. */
export async function insertRooRooRecord(
  tx: Tx,
  input: {
    rooRooDepositId: string;
    callId: string;
    /** Which kind of call `callId` is; `stp.check_match` insists the two agree. */
    source: 'CONFIRM_RESPONSE' | 'TRANSFER_RESPONSE' | 'MANUAL_QUERY' | 'EVENT_QUERY';
    /** The account Integral booked the credit on. */
    ledger: Ledger;
    currency: string;
    amount: string;
    externalRef: string | null;
    confirmRef: string | null;
    creditedAt: Date | null;
    responseBody: unknown;
  },
): Promise<string> {
  const row = await tx
    .insertInto('stp.rooroo_record')
    .values({
      rooroo_deposit_id: input.rooRooDepositId,
      source: input.source,
      call_id: input.callId,
      ledger_provider: input.ledger.provider,
      ledger_cpty_org: input.ledger.cptyOrg,
      ledger_cpty_account: input.ledger.cptyAccount,
      currency: input.currency,
      amount: input.amount,
      external_ref: input.externalRef,
      confirm_ref: input.confirmRef,
      credited_at: input.creditedAt,
      response_body: JSON.stringify(input.responseBody ?? {}),
    })
    .returning('rooroo_record_id')
    .executeTakeFirstOrThrow();
  return String(row.rooroo_record_id);
}

/** The pairing of the deposit with that record: MATCHED, or MISMATCH naming what differs. */
export async function insertDepositMatch(
  tx: Tx,
  input: {
    txnId: string;
    rooRooRecordId: string;
    mismatchFields: readonly string[];
    note: string | null;
    /** Set when a person, not the system, paired the deposit with the record. */
    manualBy?: string;
    /** Set when that pairing was approved by a second person (`ck_match_manual`). */
    approval?: { readonly requestId: string; readonly approvedBy: string };
  },
): Promise<void> {
  await tx
    .insertInto('stp.deposit_match')
    .values({
      txn_id: input.txnId,
      rooroo_record_id: input.rooRooRecordId,
      match_status: input.mismatchFields.length === 0 ? 'MATCHED' : 'MISMATCH',
      match_method: input.manualBy ? 'MANUAL' : 'AUTO',
      mismatch_fields: input.mismatchFields.length === 0 ? null : [...input.mismatchFields],
      matched_by: input.manualBy ?? SYSTEM_USER_ID,
      approval_request_id: input.approval?.requestId ?? null,
      approved_by: input.approval?.approvedBy ?? null,
      note: input.note,
    })
    .execute();
}

/** Why a deposit that RooRooEx did not credit is waiting, as far as the call log can tell. */
export interface CreditFailure {
  /**
   * NOT_READY  nothing was sent: the customer, the currency or the amount is not usable yet
   * NOT_SENT   the attempt stopped before sending (sign-in or connection): nothing moved
   * REFUSED    Integral answered with an error: nothing moved
   * UNKNOWN    no usable answer: it may or may not have been credited
   * CREDITED   Integral accepted it, but it is not recorded here (no transaction id)
   */
  readonly kind: 'NOT_READY' | 'NOT_SENT' | 'REFUSED' | 'UNKNOWN' | 'CREDITED';
  /** Integral's `errorCode`, for REFUSED. */
  readonly errorCode: string | null;
  /** What the last attempt said, in words. */
  readonly message: string | null;
  /** The external transaction id sent to Integral: the deposit's own transaction number. */
  readonly externalTransactionId: string;
  /** Attempts made so far. */
  readonly attempts: number;
}

/** Reads the credit calls of one deposit and says what state they leave it in. */
export async function describeCreditFailure(
  q: Queryable,
  txnId: string,
): Promise<CreditFailure | null> {
  const deposit = await q
    .selectFrom('stp.deposit_transaction')
    .select(['provider_txn_id', 'retry_count'])
    .where('txn_id', '=', txnId)
    .executeTakeFirst();
  if (!deposit) return null;
  const calls = await q
    .selectFrom('stp.rooroo_call_log')
    .select(['result', 'error_message'])
    .where('txn_id', '=', txnId)
    .where('call_type', '=', 'CREATE_DEPOSIT')
    .orderBy('call_id', 'desc')
    .execute();
  const base = {
    externalTransactionId: deposit.provider_txn_id,
    attempts: Number(deposit.retry_count),
  };
  const last = calls[0];
  if (calls.some((c) => c.result === 'SUCCESS')) {
    return { ...base, kind: 'CREDITED', errorCode: null, message: last?.error_message ?? null };
  }
  if (!last) {
    // An attempt that started and never wrote its call: the process stopped mid-send.
    return deposit.retry_count > 0
      ? { ...base, kind: 'UNKNOWN', errorCode: null, message: null }
      : { ...base, kind: 'NOT_READY', errorCode: null, message: null };
  }
  if (last.result === 'RETRYABLE') {
    return { ...base, kind: 'UNKNOWN', errorCode: null, message: last.error_message };
  }
  const refused = /^refused:\s*(\S+)/.exec(last.error_message ?? '');
  if (refused) {
    return {
      ...base,
      kind: 'REFUSED',
      errorCode: refused[1] ?? null,
      message: last.error_message,
    };
  }
  return { ...base, kind: 'NOT_SENT', errorCode: null, message: last.error_message };
}
