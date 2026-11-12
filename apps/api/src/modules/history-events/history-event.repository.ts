import type { AccountEvent, Ledger } from '@stp/rooroo-ex-client';
import { sql } from 'kysely';
import type { Queryable, Tx } from '../../common/db/db';

/** Rows per INSERT: a busy ledger can report thousands of events in one answer. */
const CHUNK = 500;

/**
 * Stores events Integral reported for one ledger, and re-stamps the ones already stored.
 *
 * `transaction_id` is Integral's own id for the event, so reading an event again never duplicates
 * it: the row keeps its data (an event does not change on Integral) and only `refreshed_at` and
 * `source_stp` move. `source_stp` is recomputed every time, so a deposit or withdrawal that was
 * recorded here after the event was first read is picked up on the next read.
 *
 * `source_stp` is true when the event's `externalTransactionId` equals a deposit's
 * `provider_txn_id` or a withdrawal's `external_transaction_id`. Nothing else takes part: not the
 * event type, not `transactionId`, not `ticket`. (The withdrawal side compares through
 * `lower(...)` first only so the existing case-insensitive unique index can be used, then insists
 * on the exact value.)
 *
 * Returns how many rows were new (`inserted`) and how many were written in all (`touched`).
 */
export async function upsertEvents(
  tx: Tx,
  ledger: Ledger,
  events: readonly AccountEvent[],
  refreshedAt: Date,
): Promise<{ inserted: number; touched: number }> {
  // A statement cannot touch the same row twice, so an id repeated within one answer counts once.
  const unique = [...new Map(events.map((e) => [e.transactionId, e])).values()];
  let inserted = 0;
  for (let i = 0; i < unique.length; i += CHUNK) {
    const rows = unique.slice(i, i + CHUNK).map(
      (e) => sql`(
        ${e.transactionId}::text, ${e.eventType}::text, ${e.externalTransactionId}::text,
        ${e.ticket}::text, ${e.notes}::text, ${e.user}::text, ${e.createdDate}::timestamptz,
        ${e.amount}::numeric, ${e.balance}::numeric, ${e.currency}::text)`,
    );
    const { rows: result } = await sql<{ inserted: boolean }>`
      insert into stp.history_event
        (transaction_id, event_type, external_transaction_id, ticket, notes, integral_user,
         created_date, amount, balance, currency,
         ledger_provider, ledger_cpty_org, ledger_cpty_account, source_stp, refreshed_at)
      select v.transaction_id, v.event_type, v.external_transaction_id, v.ticket, v.notes,
             v.integral_user, v.created_date, v.amount, v.balance, v.currency,
             ${ledger.provider}, ${ledger.cptyOrg}, ${ledger.cptyAccount},
             (v.external_transaction_id is not null and (
                exists (select 1 from stp.deposit_transaction d
                         where d.provider_txn_id = v.external_transaction_id)
                or exists (select 1 from stp.withdrawal_transaction w
                            where lower(w.external_transaction_id) = lower(v.external_transaction_id)
                              and w.external_transaction_id = v.external_transaction_id))),
             ${refreshedAt}::timestamptz
        from (values ${sql.join(rows)})
             as v(transaction_id, event_type, external_transaction_id, ticket, notes,
                  integral_user, created_date, amount, balance, currency)
      on conflict (transaction_id) do update
        set refreshed_at = excluded.refreshed_at,
            source_stp = excluded.source_stp
      returning (xmax = 0) as inserted
    `.execute(tx);
    inserted += result.filter((r) => r.inserted).length;
  }
  return { inserted, touched: unique.length };
}

/**
 * The accounts a sync asks Integral about: every customer that is not closed or deleted and has a
 * complete RooRooEx account, each once. One call per account returns every currency.
 */
export async function listSyncTargets(q: Queryable): Promise<readonly Ledger[]> {
  const rows = await q
    .selectFrom('customer.customer')
    .select(['ledger_provider', 'ledger_cpty_org', 'ledger_cpty_account'])
    .distinct()
    .where('status', 'not in', ['CLOSED', 'DELETED'])
    .where('ledger_provider', 'is not', null)
    .where('ledger_cpty_org', 'is not', null)
    .where('ledger_cpty_account', 'is not', null)
    .orderBy('ledger_cpty_org')
    .orderBy('ledger_cpty_account')
    .execute();
  return rows.map((r) => ({
    provider: r.ledger_provider as string,
    cptyOrg: r.ledger_cpty_org as string,
    cptyAccount: r.ledger_cpty_account as string,
  }));
}

/** The key a ledger is known by in sets and maps. */
export const ledgerKey = (l: Ledger): string =>
  `${l.provider}\u0000${l.cptyOrg}\u0000${l.cptyAccount}`;

/** The accounts whose whole history has been read (`stp.history_event_backfill`). */
export async function listBackfilledLedgers(q: Queryable): Promise<ReadonlySet<string>> {
  const rows = await q
    .selectFrom('stp.history_event_backfill')
    .select(['ledger_provider', 'ledger_cpty_org', 'ledger_cpty_account'])
    .where('backfilled_at', 'is not', null)
    .execute();
  return new Set(
    rows.map((r) =>
      ledgerKey({
        provider: r.ledger_provider,
        cptyOrg: r.ledger_cpty_org,
        cptyAccount: r.ledger_cpty_account,
      }),
    ),
  );
}

/**
 * How many of the accounts a sync covers have never had a full read tried at all. A failed try
 * leaves a row and does not count, so an account Integral cannot read does not keep this above
 * zero for ever (and so does not make every page open call Integral).
 */
export async function countUnattemptedLedgers(q: Queryable): Promise<number> {
  const { rows } = await sql<{ n: string }>`
    select count(*)::text as n from (
      select distinct ledger_provider, ledger_cpty_org, ledger_cpty_account
        from customer.customer
       where status not in ('CLOSED', 'DELETED')
         and ledger_provider is not null and ledger_cpty_org is not null
         and ledger_cpty_account is not null) c
     where not exists (
       select 1 from stp.history_event_backfill b
        where b.ledger_provider = c.ledger_provider
          and b.ledger_cpty_org = c.ledger_cpty_org
          and b.ledger_cpty_account = c.ledger_cpty_account)
  `.execute(q);
  return Number(rows[0]?.n ?? 0);
}

/**
 * Records a full read of one account: done (`events` stored), or failed (`error`). A success
 * replaces whatever was there, so a full update that is asked for again moves the time forward; a
 * failure never undoes a success, because an account that has its history is not read in full
 * again just because one more full read failed.
 */
export async function recordBackfill(
  tx: Tx,
  ledger: Ledger,
  outcome: { readonly at: Date } & (
    | { readonly events: number; readonly error?: undefined }
    | { readonly error: string; readonly events?: undefined }
  ),
): Promise<void> {
  const done = outcome.error === undefined;
  await sql`
    insert into stp.history_event_backfill
      (ledger_provider, ledger_cpty_org, ledger_cpty_account, attempted_at, backfilled_at, events, error)
    values (${ledger.provider}, ${ledger.cptyOrg}, ${ledger.cptyAccount}, ${outcome.at}::timestamptz,
            ${done ? outcome.at : null}::timestamptz, ${outcome.events ?? 0},
            ${done ? null : outcome.error})
    on conflict (ledger_provider, ledger_cpty_org, ledger_cpty_account) do update
      set attempted_at = excluded.attempted_at,
          backfilled_at = excluded.backfilled_at,
          events = excluded.events,
          error = excluded.error
      where stp.history_event_backfill.backfilled_at is null
         or excluded.backfilled_at is not null
  `.execute(tx);
}

/** What started a sync run. */
export type SyncTrigger = 'PAGE_OPEN' | 'UPDATE_BUTTON' | 'NIGHTLY';

/** What the last sync run did: the one row of `stp.history_event_sync_state`. */
export interface SyncState {
  readonly lastAttemptAt: Date;
  /** Null until a run has succeeded. */
  readonly lastSuccessAt: Date | null;
  readonly lastTrigger: SyncTrigger;
  /** The `fromDate` the run asked for, `yyyy-MM-dd`. */
  readonly lastFromDate: string;
  readonly lastLedgers: number;
  readonly lastEvents: number;
  readonly lastInserted: number;
  readonly lastFailures: number;
  /** The first failure's reason; null when every call worked. */
  readonly lastError: string | null;
}

/** A finished run, to be recorded. `success` moves `last_success_at`; every run moves `last_attempt_at`. */
export interface SyncRun {
  readonly at: Date;
  readonly trigger: SyncTrigger;
  readonly fromDate: string;
  readonly ledgers: number;
  readonly events: number;
  readonly inserted: number;
  readonly failures: number;
  readonly error: string | null;
  readonly success: boolean;
}

export async function readSyncState(q: Queryable): Promise<SyncState | null> {
  const row = await q
    .selectFrom('stp.history_event_sync_state')
    .select([
      'last_attempt_at',
      'last_success_at',
      'last_trigger',
      sql<string>`to_char(last_from_date, 'YYYY-MM-DD')`.as('last_from_date'),
      'last_ledgers',
      'last_events',
      'last_inserted',
      'last_failures',
      'last_error',
    ])
    .where('id', '=', 1)
    .executeTakeFirst();
  if (!row) return null;
  return {
    lastAttemptAt: row.last_attempt_at,
    lastSuccessAt: row.last_success_at,
    lastTrigger: row.last_trigger as SyncTrigger,
    lastFromDate: row.last_from_date,
    lastLedgers: row.last_ledgers,
    lastEvents: row.last_events,
    lastInserted: row.last_inserted,
    lastFailures: row.last_failures,
    lastError: row.last_error,
  };
}

/** Records a run in the single row. A failed run leaves `last_success_at` where it was. */
export async function recordSyncRun(tx: Tx, run: SyncRun): Promise<void> {
  await sql`
    insert into stp.history_event_sync_state
      (id, last_attempt_at, last_success_at, last_trigger, last_from_date, last_ledgers,
       last_events, last_inserted, last_failures, last_error)
    values (1, ${run.at}::timestamptz, ${run.success ? run.at : null}::timestamptz, ${run.trigger},
            ${run.fromDate}::date, ${run.ledgers}, ${run.events}, ${run.inserted},
            ${run.failures}, ${run.error})
    on conflict (id) do update
      set last_attempt_at = excluded.last_attempt_at,
          last_success_at = coalesce(excluded.last_success_at,
                                     stp.history_event_sync_state.last_success_at),
          last_trigger = excluded.last_trigger,
          last_from_date = excluded.last_from_date,
          last_ledgers = excluded.last_ledgers,
          last_events = excluded.last_events,
          last_inserted = excluded.last_inserted,
          last_failures = excluded.last_failures,
          last_error = excluded.last_error,
          updated_at = now()
  `.execute(tx);
}

/** The time zones the console can show events in; day filters are days in the chosen one. */
export const HISTORY_TIME_ZONES = ['UTC', 'Australia/Sydney'] as const;
export type HistoryTz = (typeof HISTORY_TIME_ZONES)[number];

/** What the history list can be narrowed by. `fromDate`/`toDate` are inclusive days in `tz`. */
export interface HistoryEventFilter {
  /** Contains, case-insensitive; exactly equal when `exact`. */
  readonly cptyOrg?: string;
  /** Contains, case-insensitive; exactly equal when `exact`. */
  readonly cptyLe?: string;
  /** Contains, case-insensitive: the id the event was made with on Integral's side (ours or not). */
  readonly externalTransactionId?: string;
  /** Exactly equal. The third of the three fields that locate a customer's account. */
  readonly provider?: string;
  /**
   * Match `cptyOrg` and `cptyLe` exactly instead of as "contains". For a link from one customer's
   * balance, which must show that account and not every account whose name contains it.
   */
  readonly exact?: boolean;
  /** Any of these currencies (exact codes). Empty or absent: every currency. */
  readonly currencies?: readonly string[];
  /** `yyyy-MM-dd`. */
  readonly fromDate?: string;
  /** `yyyy-MM-dd`. */
  readonly toDate?: string;
  readonly tz: HistoryTz;
}

/** One stored event, as the console and the CSV read it. `amount` and `balance` are decimal strings. */
export interface HistoryEventRow {
  readonly transactionId: string;
  readonly eventType: 'Deposit' | 'Withdraw';
  readonly externalTransactionId: string | null;
  readonly ticket: string | null;
  readonly notes: string | null;
  readonly user: string | null;
  readonly createdDate: Date;
  readonly amount: string;
  /** From the broker's side (a customer deposit is negative). */
  readonly balance: string;
  readonly currency: string;
  readonly cptyOrg: string;
  readonly cptyLe: string;
  readonly sourceStp: boolean;
  readonly refreshedAt: Date;
}

/** `%`, `_` and the escape character itself typed in a search box are letters, not wildcards. */
export function escapeLike(text: string): string {
  return text.replace(/[\\%_]/g, (c) => `\\${c}`);
}

function whereOf(filter: HistoryEventFilter) {
  const parts = [sql`true`];
  if (filter.provider) parts.push(sql`ledger_provider = ${filter.provider}`);
  if (filter.cptyOrg) {
    parts.push(
      filter.exact
        ? sql`ledger_cpty_org = ${filter.cptyOrg}`
        : sql`ledger_cpty_org ilike ${`%${escapeLike(filter.cptyOrg)}%`} escape '\\'`,
    );
  }
  if (filter.cptyLe) {
    parts.push(
      filter.exact
        ? sql`ledger_cpty_account = ${filter.cptyLe}`
        : sql`ledger_cpty_account ilike ${`%${escapeLike(filter.cptyLe)}%`} escape '\\'`,
    );
  }
  if (filter.externalTransactionId) {
    parts.push(
      sql`external_transaction_id ilike ${`%${escapeLike(filter.externalTransactionId)}%`} escape '\\'`,
    );
  }
  if (filter.currencies && filter.currencies.length > 0) {
    parts.push(sql`currency in (${sql.join(filter.currencies.map((c) => sql`${c}`))})`);
  }
  if (filter.fromDate) {
    parts.push(
      sql`created_date >= (${filter.fromDate}::date::timestamp at time zone ${filter.tz})`,
    );
  }
  if (filter.toDate) {
    parts.push(
      sql`created_date < ((${filter.toDate}::date + 1)::timestamp at time zone ${filter.tz})`,
    );
  }
  return sql.join(parts, sql` and `);
}

/** Newest first. */
export async function listEvents(
  q: Queryable,
  filter: HistoryEventFilter,
  page: { readonly limit: number; readonly offset: number },
): Promise<readonly HistoryEventRow[]> {
  const { rows } = await sql<{
    transaction_id: string;
    event_type: 'Deposit' | 'Withdraw';
    external_transaction_id: string | null;
    ticket: string | null;
    notes: string | null;
    integral_user: string | null;
    created_date: Date;
    amount: string;
    balance: string;
    currency: string;
    ledger_cpty_org: string;
    ledger_cpty_account: string;
    source_stp: boolean;
    refreshed_at: Date;
  }>`
    select transaction_id, event_type, external_transaction_id, ticket, notes, integral_user,
           created_date, amount, balance, currency, ledger_cpty_org, ledger_cpty_account,
           source_stp, refreshed_at
      from stp.history_event
     where ${whereOf(filter)}
     order by created_date desc, transaction_id desc
     limit ${page.limit} offset ${page.offset}
  `.execute(q);
  return rows.map((r) => ({
    transactionId: r.transaction_id,
    eventType: r.event_type,
    externalTransactionId: r.external_transaction_id,
    ticket: r.ticket,
    notes: r.notes,
    user: r.integral_user,
    createdDate: r.created_date,
    amount: r.amount,
    balance: r.balance,
    currency: r.currency,
    cptyOrg: r.ledger_cpty_org,
    cptyLe: r.ledger_cpty_account,
    sourceStp: r.source_stp,
    refreshedAt: r.refreshed_at,
  }));
}

export async function countEvents(q: Queryable, filter: HistoryEventFilter): Promise<number> {
  const { rows } = await sql<{ n: string }>`
    select count(*)::text as n from stp.history_event where ${whereOf(filter)}
  `.execute(q);
  return Number(rows[0]?.n ?? 0);
}

/** The currencies present in the table, for the filter's dropdown. */
export async function distinctCurrencies(q: Queryable): Promise<string[]> {
  const rows = await q
    .selectFrom('stp.history_event')
    .select('currency')
    .distinct()
    .orderBy('currency')
    .execute();
  return rows.map((r) => r.currency);
}
