import { PAGE_SIZE } from '../lib/use-paging';
import type { DisplayTz } from '../lib/format-time';
import { api, qs } from './http';

/**
 * The deposit and withdrawal events Integral holds for our customers' accounts, as the API
 * reports them from its own table. Field names are the API's, so there is no translation here.
 *
 * Amounts are strings from end to end. Times are UTC instants; the page shows them in UTC or
 * Australian time with `formatTime`.
 */
export type HistoryEvent = {
  /** Integral's own id for the event. */
  readonly transactionId: string;
  readonly eventType: 'Deposit' | 'Withdraw';
  readonly externalTransactionId: string | null;
  readonly ticket: string | null;
  readonly notes: string | null;
  readonly user: string | null;
  readonly createdDate: string;
  /** Integral's sign: negative for a withdrawal. */
  readonly amount: string;
  /** From the broker's side: a customer deposit makes it more negative. */
  readonly balance: string;
  readonly currency: string;
  readonly cptyOrg: string;
  readonly cptyLe: string;
  /** True when the external id is the id of a deposit or withdrawal made through this system. */
  readonly sourceStp: boolean;
  readonly refreshedAt: string;
};

/** Where the page is. A link to it carries its filters in the query string (`historyEventsPath`). */
export const HISTORY_EVENTS_ROUTE = '/customers/history-events';

/**
 * The page, opened on one customer account's events in one currency: what a customer's balance
 * links to. The account is located by its three fields (`exact`, so only that account matches and
 * not every one whose name contains it); the currency is the asset that was clicked.
 */
export function historyEventsPath(account: {
  readonly provider: string | null;
  readonly cptyOrg: string;
  readonly cptyLe: string;
  readonly currency: string;
}): string {
  return `${HISTORY_EVENTS_ROUTE}${qs({
    ...(account.provider ? { provider: account.provider } : {}),
    cptyOrg: account.cptyOrg,
    cptyLe: account.cptyLe,
    currency: account.currency,
    exact: 'true',
  })}`;
}

export type HistoryEventFilters = {
  readonly cptyOrg: string;
  readonly cptyLe: string;
  /** Contains, ignoring case: the id the event was made with. */
  readonly externalTransactionId: string;
  /** Exactly equal: the third field that locates an account. Empty for any. */
  readonly provider: string;
  /** Match `cptyOrg` and `cptyLe` exactly instead of as "contains". */
  readonly exact: boolean;
  /** Any of these currencies; none for all. */
  readonly currency: readonly string[];
  /** `yyyy-MM-dd`, a day in `tz`; empty for no bound. */
  readonly fromDate: string;
  readonly toDate: string;
  readonly tz: DisplayTz;
};

export type HistoryEventList = {
  readonly rows: readonly HistoryEvent[];
  readonly total: number;
  /** When the last successful sync finished (UTC), or null if none has. */
  readonly lastRefreshedAt: string | null;
};

export type HistorySyncSummary = {
  readonly ledgers: number;
  readonly events: number;
  readonly inserted: number;
  /** Accounts whose whole history was read for the first time in this run. */
  readonly backfilled: number;
  readonly failures: readonly { cptyOrg: string; cptyAccount: string; reason: string }[];
  readonly balanceRefresh: { readonly ledgers: number; readonly failures: number };
};

export type HistoryRefresh = { readonly refreshed: true; readonly summary: HistorySyncSummary };

export type HistoryRefreshIfStale = {
  readonly refreshed: boolean;
  readonly lastRefreshedAt: string | null;
  readonly summary?: HistorySyncSummary;
};

const filterParams = (f: HistoryEventFilters) => ({
  cptyOrg: f.cptyOrg.trim(),
  cptyLe: f.cptyLe.trim(),
  externalTransactionId: f.externalTransactionId.trim(),
  provider: f.provider,
  exact: f.exact ? 'true' : '',
  currency: f.currency.join(','),
  fromDate: f.fromDate,
  toDate: f.toDate,
  tz: f.tz,
});

/** One page of the stored events, newest first. Read from the API's table, never from Integral. */
export async function listHistoryEvents(
  filters: HistoryEventFilters,
  offset: number,
): Promise<HistoryEventList> {
  const body = await api.get<{
    events: HistoryEvent[];
    total: number;
    lastRefreshedAt: string | null;
  }>(`/api/v1/history-events${qs({ ...filterParams(filters), limit: PAGE_SIZE, offset })}`);
  return { rows: body.events, total: body.total, lastRefreshedAt: body.lastRefreshedAt };
}

/** The currencies present in the stored events, for the filter. */
export async function listHistoryCurrencies(): Promise<string[]> {
  return (await api.get<{ currencies: string[] }>('/api/v1/history-events/currencies')).currencies;
}

/** What the Update button does: read the new events, or the whole history of every account again. */
export type UpdateMode = 'update' | 'full';

/**
 * Reads events from Integral now (read-only) and stores them: from today on, or with `full` every
 * account's whole history again (which can take a while). An account never read before is always
 * read in full.
 */
export function refreshHistoryEvents(mode: UpdateMode = 'update'): Promise<HistoryRefresh> {
  return api.post<HistoryRefresh>(
    '/api/v1/history-events/refresh',
    mode === 'full' ? { full: true } : undefined,
  );
}

/** What the page calls when it opens: syncs only if the last successful sync is over 60 minutes old. */
export function refreshHistoryEventsIfStale(): Promise<HistoryRefreshIfStale> {
  return api.post<HistoryRefreshIfStale>('/api/v1/history-events/refresh-if-stale');
}

/** Downloads the events that match the filters as a CSV file, in the chosen time zone. */
export async function exportHistoryEventsCsv(filters: HistoryEventFilters): Promise<void> {
  const blob = await api.blob(`/api/v1/history-events/export${qs(filterParams(filters))}`);
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `history-events-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}
