import { api, qs } from './http';
import { PAGE_SIZE } from '../lib/use-paging';
import type { RequestOpened } from './iam';
import type { Page } from './empty';
import type { Customer, CustomerStatus } from './types';

/** What `GET /api/v1/customers` returns. */
type CustomerList = { readonly rows: readonly Customer[]; readonly total: number };

/** The numbers on the status tabs. One per status in `customer.dict_customer_status`. */
export type CustomerCounts = Record<CustomerStatus, number>;

export type CustomerQuery = {
  readonly search: string;
  /** '' is the console's word for the All tab; the API takes the parameter being absent. */
  readonly status: CustomerStatus | '';
  /** Rows before the page asked for. Absent = the first page. */
  readonly offset?: number | undefined;
  /** Rows per page. Absent = a page; the pickers ask for the most the API allows. */
  readonly limit?: number | undefined;
};

/**
 * The customer book.
 *
 * The API and the console agree on field names here, so there is no translation — unlike the
 * whitelist, where they do not. What this module does carry is the shape of the query: the
 * search and the status tab go to the API rather than filtering a page of rows in the browser.
 * A page is at most 50 customers, so local filtering described the slice the console happened
 * to hold, and a customer past the first page was invisible to a search that should have found
 * them. An operator who cannot find a customer creates a second one.
 */
export async function listCustomers(q: CustomerQuery): Promise<Page<Customer>> {
  const page = await api.get<CustomerList>(
    `/api/v1/customers${qs({
      search: q.search,
      status: q.status,
      limit: q.limit ?? PAGE_SIZE,
      offset: q.offset,
    })}`,
  );
  return { ...page, wired: true };
}

/** The tab counts, under the same search as the list so the two agree. */
export async function customerCounts(search: string): Promise<CustomerCounts> {
  return api.get<CustomerCounts>(`/api/v1/customers/counts${qs({ search })}`);
}

/** What a balance refresh did. */
export type BalanceRefresh = {
  readonly organisations: number;
  readonly accounts: number;
  readonly balances: number;
  /** Organisations RooRooEx could not be asked about; the rest were refreshed. */
  readonly failures: readonly { readonly cptyOrg: string; readonly reason: string }[];
};

/** Reads every customer's balances from RooRooEx and stores them. Moves no money. */
export function refreshCustomerBalances(): Promise<BalanceRefresh> {
  return api.post<BalanceRefresh>('/api/v1/customers/refresh-balances', {});
}

/** What a sync of the customers from RooRooEx did. */
export type CustomerSync = {
  readonly organisations: number;
  readonly accounts: number;
  /** Accounts that were not customers yet and now are. */
  readonly created: number;
  /** Accounts waiting for a second person's approval before they become customers. */
  readonly requested: number;
  /** Accounts that already were customers and were left alone. */
  readonly existing: number;
  /** Balances stored for the new customers. */
  readonly balances: number;
  readonly skipped: readonly {
    readonly cptyOrg: string;
    readonly cptyAccount: string;
    readonly reason: string;
  }[];
  readonly failures: readonly { readonly cptyOrg: string; readonly reason: string }[];
};

/** Creates the customers that exist on RooRooEx but not here. Moves no money. */
export function syncCustomersFromRooRoo(): Promise<CustomerSync> {
  return api.post<CustomerSync>('/api/v1/customers/sync-from-rooroo', {});
}

/**
 * The asset codes any customer's ledger holds, once each. Choices for the asset box on manual
 * entry; carries nothing about whose they are.
 */
export async function listLedgerAssets(): Promise<readonly string[]> {
  const answer = await api.get<{ assets: readonly string[] }>('/api/v1/customers/ledger-assets');
  return answer.assets;
}

/** What the new-customer form can fill in for the operator. */
export type LedgerDefaults = {
  /** Our own organisation: the same for every customer. Null until the RooRooEx connection is set up. */
  readonly provider: string | null;
};

export function getLedgerDefaults(): Promise<LedgerDefaults> {
  return api.get<LedgerDefaults>('/api/v1/customers/ledger-defaults');
}

export type NewCustomer = {
  readonly name: string;
  /**
   * Where the customer is located on RooRooEx: provider (our organisation), customer
   * organisation (`cptyOrg`) and legal entity (`cptyAccount`). All three required — a customer
   * with nowhere to credit cannot be credited, so creating one would make a customer that
   * silently never works.
   */
  readonly ledgerProvider: string;
  readonly ledgerCptyOrg: string;
  readonly ledgerCptyAccount: string;
  readonly note: string | null;
  /** Why — sent always, used only when a second person has to approve the change. */
  readonly reason?: string | undefined;
};

/**
 * Creates a customer, or — when creating one needs a second person — asks for it: then the answer
 * is the request, and nothing exists yet.
 */
export async function createCustomer(input: NewCustomer): Promise<Customer | RequestOpened> {
  return api.post<Customer | RequestOpened>('/api/v1/customers', {
    ...(input.reason ? { reason: input.reason } : {}),
    name: input.name,
    ledgerProvider: input.ledgerProvider,
    ledgerCptyOrg: input.ledgerCptyOrg,
    ledgerCptyAccount: input.ledgerCptyAccount,
    // Absent, not '': an empty string would be stored as a note that is not one.
    ...(input.note ? { note: input.note } : {}),
  });
}

/** Only what changed. Every field sent is a field the change log reports as touched. */
export type CustomerChanges = {
  readonly name?: string;
  readonly ledgerProvider?: string;
  readonly ledgerCptyOrg?: string;
  readonly ledgerCptyAccount?: string;
  readonly note?: string | null;
  readonly status?: CustomerStatus;
  /** Why — used only when a second person has to approve the change. */
  readonly reason?: string;
};

/** Changes a customer, or asks for the change (the answer is then the request). */
export async function updateCustomer(
  customerId: string,
  changes: CustomerChanges,
): Promise<Customer | RequestOpened> {
  return api.patch<Customer | RequestOpened>(`/api/v1/customers/${customerId}`, changes);
}

/**
 * The fields that differ between a form's values and the record it was opened on.
 *
 * Built here rather than in the page because "what changed" is a question about the API's
 * contract: the API refuses an empty patch, and a patch carrying unchanged fields writes a
 * change-log row claiming they changed.
 */
export function customerDiff(before: Customer, after: NewCustomer): CustomerChanges {
  const changes: Record<string, unknown> = {};
  if (after.name !== before.name) changes['name'] = after.name;
  for (const field of ['ledgerProvider', 'ledgerCptyOrg', 'ledgerCptyAccount'] as const) {
    if (after[field] !== (before[field] ?? '')) changes[field] = after[field];
  }
  // `null` and `''` both mean "no note"; only a real difference counts as a change.
  if ((after.note ?? '') !== (before.note ?? '')) changes['note'] = after.note;
  return changes as CustomerChanges;
}
