import { formatAmount } from '../deposits/deposit-response';
import type { HistoryEventRow } from './history-event.repository';
import type { HistorySyncSummary } from './history-event-sync.service';

/** One deposit or withdrawal Integral recorded for one of our customers' accounts. */
export class HistoryEventResponse {
  /** Integral's own id for the event: its key. */
  readonly transactionId!: string;
  readonly eventType!: 'Deposit' | 'Withdraw';
  /** What ties it to a transaction of ours. */
  readonly externalTransactionId!: string | null;
  readonly ticket!: string | null;
  readonly notes!: string | null;
  /** The Integral user who made it. */
  readonly user!: string | null;
  /** UTC instant. The console shows it in UTC or Australian time. */
  readonly createdDate!: string;
  /** Integral's sign: negative for a withdrawal. */
  readonly amount!: string;
  /** From the broker's side: a customer deposit makes it more negative. */
  readonly balance!: string;
  readonly currency!: string;
  readonly cptyOrg!: string;
  readonly cptyLe!: string;
  /** True when `externalTransactionId` is the id of a deposit or withdrawal of this system. */
  readonly sourceStp!: boolean;
  /** UTC instant this event was last read from Integral. */
  readonly refreshedAt!: string;
}

export class HistoryEventListResponse {
  readonly events!: HistoryEventResponse[];
  /** How many events match the filters, over all pages. */
  readonly total!: number;
  /** When the last successful sync finished (UTC); null if none has. */
  readonly lastRefreshedAt!: string | null;
}

export class HistoryCurrenciesResponse {
  /** The currencies present in the stored events, sorted. */
  readonly currencies!: string[];
}

export class HistorySyncFailureResponse {
  readonly cptyOrg!: string;
  readonly cptyAccount!: string;
  readonly reason!: string;
}

export class HistorySyncSummaryResponse {
  /** Accounts asked about, one call each. */
  readonly ledgers!: number;
  /** Events Integral reported, new or already stored. */
  readonly events!: number;
  /** Events stored for the first time. */
  readonly inserted!: number;
  /** Accounts whose whole history was read for the first time in this run. */
  readonly backfilled!: number;
  /** Accounts whose call failed, and why; the others were synced regardless. */
  readonly failures!: HistorySyncFailureResponse[];
  /** The balance refresh of the accounts that got new events. */
  readonly balanceRefresh!: { readonly ledgers: number; readonly failures: number };
}

export class HistoryRefreshResponse {
  readonly refreshed!: true;
  readonly summary!: HistorySyncSummaryResponse;
}

export class HistoryRefreshIfStaleResponse {
  /** False when the last successful sync was recent enough and nothing was asked of Integral. */
  readonly refreshed!: boolean;
  readonly lastRefreshedAt!: string | null;
  readonly summary?: HistorySyncSummaryResponse;
}

export function toHistoryEventResponse(r: HistoryEventRow): HistoryEventResponse {
  return {
    transactionId: r.transactionId,
    eventType: r.eventType,
    externalTransactionId: r.externalTransactionId,
    ticket: r.ticket,
    notes: r.notes,
    user: r.user,
    createdDate: r.createdDate.toISOString(),
    amount: formatAmount(r.amount),
    balance: formatAmount(r.balance),
    currency: r.currency,
    cptyOrg: r.cptyOrg,
    cptyLe: r.cptyLe,
    sourceStp: r.sourceStp,
    refreshedAt: r.refreshedAt.toISOString(),
  };
}

export function toSummaryResponse(s: HistorySyncSummary): HistorySyncSummaryResponse {
  return {
    ledgers: s.ledgers,
    events: s.events,
    inserted: s.inserted,
    backfilled: s.backfilled,
    failures: s.failures.map((f) => ({ ...f })),
    balanceRefresh: { ...s.balanceRefresh },
  };
}
