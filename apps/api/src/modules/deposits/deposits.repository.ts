import type { DepositStatus, WaitingConfirmReason } from '@stp/shared';
import { sql } from 'kysely';
import type { Queryable } from '../../common/db/db';
import type { DepositRow } from './deposit-response';
import { riskStateCondition, type RiskState } from '../risk-core/risk-state-filter';
import { escapeLike } from './escape-like';

export interface DepositFilter {
  readonly status?: DepositStatus | undefined;
  readonly reason?: WaitingConfirmReason | undefined;
  readonly search?: string | undefined;
  readonly channel?: string | undefined;
  readonly kind?: 'FIAT' | 'CRYPTO' | undefined;
  readonly riskState?: RiskState | undefined;
  readonly limit: number;
  readonly offset: number;
}

/** The plain columns `toDepositResponse` reads. Named once: three queries select the same set. */
const COLUMNS = [
  'd.txn_id',
  'd.provider_txn_id',
  'm.received_at',
  'd.occurred_at',
  'd.channel_code',
  'd.rail',
  'd.currency',
  'd.amount',
  'd.fee_amount',
  'd.sender_account_name',
  'd.sender_address',
  'd.reference',
  'd.network',
  'c.customer_name',
  'd.customer_id',
  'd.status',
  'd.wc_reason',
  'd.tx_hash',
  'u.display_name as entered_by_name',
] as const;

/**
 * The join every deposit query needs: the message for its arrival time and who entered it, the
 * customer for a name. Both left joins reach at most one row (by primary key), so the count
 * queries built on this count deposits, not join rows.
 */
function base(q: Queryable) {
  return q
    .selectFrom('stp.deposit_transaction as d')
    .innerJoin('raw.raw_message as m', 'm.raw_message_id', 'd.raw_message_id')
    .leftJoin('customer.customer as c', 'c.customer_id', 'd.customer_id')
    .leftJoin('iam.user_account as u', 'u.user_id', 'm.entered_by');
}

/**
 * Every value `toDepositResponse` reads.
 *
 * The Integral transaction id is a subquery too: it is the `transactionId` Integral answered
 * with when it credited the deposit, kept as `rooroo_record.rooroo_deposit_id` and reached
 * through the one MATCHED `deposit_match` a deposit can have (`ux_match_txn_matched`).
 *
 * The note is a subquery rather than a join. It lives on the history row that created the
 * deposit — the only one with no `from_status` — and a join would repeat the deposit in the
 * list for any second such row, where a subquery picks one.
 */
function selectRow(query: ReturnType<typeof base>) {
  return query
    .select(COLUMNS)
    .select((eb) =>
      eb
        .selectFrom('stp.deposit_match as dm')
        .innerJoin('stp.rooroo_record as rr', 'rr.rooroo_record_id', 'dm.rooroo_record_id')
        .select('rr.rooroo_deposit_id')
        .whereRef('dm.txn_id', '=', 'd.txn_id')
        .where('dm.match_status', '=', 'MATCHED')
        .as('rooroo_transaction_id'),
    )
    .select((eb) =>
      eb
        .selectFrom('stp.status_history as h')
        .select('h.note')
        .whereRef('h.txn_id', '=', 'd.txn_id')
        .where('h.from_status', 'is', null)
        .orderBy('h.history_id')
        .limit(1)
        .as('entry_note'),
    );
}

function applyFilters<T>(query: T, f: DepositFilter): T {
  let q = query as ReturnType<typeof base>;
  if (f.status) q = q.where('d.status', '=', f.status);
  if (f.reason) q = q.where('d.wc_reason', '=', f.reason);
  if (f.channel) q = q.where('d.channel_code', '=', f.channel);
  if (f.kind) q = q.where('d.rail', '=', f.kind);
  if (f.riskState) q = q.where(riskStateCondition('DEPOSIT', sql.ref('d.txn_id'), f.riskState));
  if (f.search?.trim()) {
    /**
     * One box over the fields an operator actually has in front of them: the transaction
     * number they typed, the reference from the remittance, the customer's name, the sender's
     * name. Case-insensitive and anchored nowhere, because a person searching for "4471"
     * means "contains".
     *
     * Parameterised, never string-built (guide section 11). The account number and the full
     * address are deliberately NOT searchable: that would make the masked columns pointless.
     */
    // Escaped, or the operator's own '%' and '_' become wildcards — see `escapeLike`.
    const term = `%${escapeLike(f.search.trim())}%`;
    q = q.where((eb) =>
      eb.or([
        eb('d.provider_txn_id', 'ilike', term),
        eb('d.reference', 'ilike', term),
        eb('c.customer_name', 'ilike', term),
        eb('d.sender_account_name', 'ilike', term),
      ]),
    );
  }
  return q as T;
}

export async function listDeposits(
  q: Queryable,
  filter: DepositFilter,
): Promise<{ rows: readonly DepositRow[]; total: number }> {
  const rows = await selectRow(applyFilters(base(q), filter))
    // Newest first, like Waiting Confirm. `txn_id` (UUIDv7, time-ordered) breaks ties so a page is stable.
    .orderBy('m.received_at', 'desc')
    .orderBy('d.txn_id', 'desc')
    .limit(filter.limit)
    .offset(filter.offset)
    .execute();

  const counted = await applyFilters(base(q), filter)
    .select((eb) => eb.fn.countAll<string>().as('n'))
    .executeTakeFirstOrThrow();

  return { rows: rows as unknown as readonly DepositRow[], total: Number(counted.n) };
}

/** Waiting Confirm is listed newest first, as the deposits list is. */
export async function listWaitingConfirm(
  q: Queryable,
  filter: Omit<DepositFilter, 'status'>,
): Promise<{ rows: readonly DepositRow[]; total: number }> {
  const withStatus = { ...filter, status: 'WAITING_CONFIRM' as const };
  const rows = await selectRow(applyFilters(base(q), withStatus))
    .orderBy('m.received_at', 'desc')
    .orderBy('d.txn_id', 'desc')
    .limit(filter.limit)
    .offset(filter.offset)
    .execute();

  const counted = await applyFilters(base(q), withStatus)
    .select((eb) => eb.fn.countAll<string>().as('n'))
    .executeTakeFirstOrThrow();

  return { rows: rows as unknown as readonly DepositRow[], total: Number(counted.n) };
}

export interface StageCounts {
  readonly NEW: number;
  readonly PROCESSING: number;
  readonly WAITING_CONFIRM: number;
  readonly DONE: number;
  readonly FAILED: number;
  readonly byReason: Readonly<Record<string, number>>;
}

/**
 * The counts behind the deposits page's stage pipeline.
 *
 * One query rather than six: the page shows all five at once, and five round trips for one
 * header is five chances for them to disagree with each other. Until this existed the console
 * passed `ZERO_COUNTS`, so the pipeline read 0 while rows were listed below it.
 */
export async function stageCounts(q: Queryable): Promise<StageCounts> {
  const { rows } = await sql<{ status: string; wc_reason: string | null; n: string }>`
    select status, wc_reason, count(*)::text as n
    from stp.deposit_transaction
    group by status, wc_reason
  `.execute(q);

  const counts: Record<string, number> = {
    NEW: 0,
    PROCESSING: 0,
    WAITING_CONFIRM: 0,
    DONE: 0,
    FAILED: 0,
  };
  const byReason: Record<string, number> = {};
  for (const row of rows) {
    const n = Number(row.n);
    counts[row.status] = (counts[row.status] ?? 0) + n;
    if (row.wc_reason) byReason[row.wc_reason] = (byReason[row.wc_reason] ?? 0) + n;
  }

  return {
    NEW: counts['NEW'] ?? 0,
    PROCESSING: counts['PROCESSING'] ?? 0,
    WAITING_CONFIRM: counts['WAITING_CONFIRM'] ?? 0,
    DONE: counts['DONE'] ?? 0,
    FAILED: counts['FAILED'] ?? 0,
    byReason,
  };
}

/** One deposit by its id, in the shape the response mapper takes. */
export async function findDepositById(q: Queryable, txnId: string): Promise<DepositRow | null> {
  const row = await selectRow(base(q)).where('d.txn_id', '=', txnId).executeTakeFirst();
  return (row as DepositRow | undefined) ?? null;
}

export interface HistoryRow {
  readonly at: Date;
  readonly kind: 'STATUS' | 'ROOROO' | 'APPROVAL';
  readonly from: string | null;
  readonly to: string | null;
  readonly reason: string | null;
  readonly callResult: string | null;
  readonly attempt: number | null;
  readonly actor: string;
  readonly note: string | null;
}

/**
 * Everything that happened to a deposit, oldest first: each change of status, and each call to
 * RooRooEx. Kept to what a person scanning for "what happened" needs — never the request or the
 * answer of a call, which can carry account details and are in the call log for those who must.
 */
export async function listHistory(q: Queryable, txnId: string): Promise<readonly HistoryRow[]> {
  const statuses = await q
    .selectFrom('stp.status_history as h')
    .innerJoin('iam.user_account as u', 'u.user_id', 'h.changed_by')
    .select([
      'h.changed_at',
      'h.from_status',
      'h.to_status',
      'h.wc_reason',
      'h.note',
      'u.display_name',
      'u.user_type',
    ])
    .where('h.txn_id', '=', txnId)
    .execute();
  const calls = await q
    .selectFrom('stp.rooroo_call_log as l')
    .innerJoin('iam.user_account as u', 'u.user_id', 'l.requested_by')
    .select([
      'l.called_at',
      'l.attempt_no',
      'l.call_type',
      'l.result',
      'l.error_message',
      'u.display_name',
      'u.user_type',
    ])
    .where('l.txn_id', '=', txnId)
    .execute();

  /**
   * The approvals behind this deposit: a manual entry that was asked for before it existed (found
   * by the idempotency key it was stored under), and a request made about it afterwards (a manual
   * confirmation, a customer assignment).
   */
  const approvals = await sql<{
    type_name: string;
    status: string;
    reason: string;
    requested_at: Date;
    decided_at: Date | null;
    decision_note: string | null;
    maker: string;
    maker_type: string;
    decider: string | null;
    decider_type: string | null;
  }>`
    select t.name as type_name, a.status, a.reason, a.requested_at, a.decided_at, a.decision_note,
           m.display_name as maker, m.user_type as maker_type,
           d.display_name as decider, d.user_type as decider_type
    from iam.approval_request a
    join iam.dict_request_type t on t.code = a.request_type
    join iam.user_account m on m.user_id = a.requested_by
    left join iam.user_account d on d.user_id = a.decided_by
    where a.txn_id = ${txnId}
       or (a.request_type = 'MANUAL_ENTRY'
           and a.proposed_data ->> 'event_id' = (
             select r.event_id
             from stp.deposit_transaction x
             join raw.raw_message r on r.raw_message_id = x.raw_message_id
             where x.txn_id = ${txnId}))`.execute(q);

  const who = (name: string, type: string) => (type === 'SYSTEM' ? 'System' : name);
  const approvalRows: HistoryRow[] = approvals.rows.flatMap((a) => [
    {
      at: a.requested_at,
      kind: 'APPROVAL' as const,
      from: null,
      to: 'REQUESTED',
      reason: a.type_name,
      callResult: null,
      attempt: null,
      actor: who(a.maker, a.maker_type),
      note: a.reason,
    },
    ...(a.decided_at && a.decider
      ? [
          {
            at: a.decided_at,
            kind: 'APPROVAL' as const,
            from: 'REQUESTED',
            to: a.status,
            reason: a.type_name,
            callResult: null,
            attempt: null,
            actor: who(a.decider, a.decider_type ?? 'HUMAN'),
            note: a.decision_note,
          },
        ]
      : []),
  ]);
  const rows: HistoryRow[] = [
    ...approvalRows,
    ...statuses.map((h) => ({
      at: h.changed_at,
      kind: 'STATUS' as const,
      from: h.from_status,
      to: h.to_status,
      reason: h.wc_reason,
      callResult: null,
      attempt: null,
      actor: who(h.display_name, h.user_type),
      note: h.note,
    })),
    ...calls.map((c) => ({
      at: c.called_at,
      kind: 'ROOROO' as const,
      from: null,
      to: null,
      reason: null,
      callResult: c.result,
      attempt: Number(c.attempt_no),
      actor: who(c.display_name, c.user_type),
      // The call type says what was asked; an operator's own check is not a credit attempt.
      note:
        c.call_type === 'QUERY_DEPOSIT' ? 'Checked on Integral by an operator' : c.error_message,
    })),
  ];
  return rows.sort((a, b) => a.at.getTime() - b.at.getTime());
}

/** A channel a deposit can have come from. */
export interface ChannelRow {
  readonly channelCode: string;
  readonly channelName: string;
  readonly status: string;
}

/**
 * Every channel, switched on or not: a channel that has been switched off still has deposits, and
 * they must stay findable. Read from the database, so a new channel appears the moment its
 * migration has run.
 */
export async function listChannels(q: Queryable): Promise<readonly ChannelRow[]> {
  const rows = await q
    .selectFrom('stp.channel')
    .select(['channel_code', 'channel_name', 'status'])
    .orderBy('channel_code')
    .execute();
  return rows.map((r) => ({
    channelCode: r.channel_code,
    channelName: r.channel_name,
    status: r.status,
  }));
}
