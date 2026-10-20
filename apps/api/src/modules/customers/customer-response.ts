import { formatAmount } from '../deposits/deposit-response';

/**
 * One currency's balance on Integral, as last read. Decimal strings from the customer's side
 * (positive = what the customer holds); `available` is `balance` less holds.
 */
export class CustomerBalanceResponse {
  readonly currency!: string;
  readonly balance!: string;
  readonly available!: string;
  /** When Integral reported it. It can be stale: other transfers move it between our reads. */
  readonly asOf!: string;
  /** Where it was read from: the answer to a credit or a debit, or a refresh. */
  readonly source!: 'DEPOSIT' | 'WITHDRAWAL' | 'REFRESH';
}

/**
 * A customer as the console sees one.
 *
 * `customerId` is its only key. On RooRooEx (Integral) it is located by three fields, which are
 * unique together — one customer per account. They are null only for a customer created before
 * the account existed, which can be seen but not credited.
 */
export class CustomerResponse {
  readonly customerId!: string;
  readonly name!: string;
  /** `provider`: the organisation that provides the exchange service — ours. */
  readonly ledgerProvider!: string | null;
  /** `cptyOrg`: the customer's organisation, which can have several legal entities. */
  readonly ledgerCptyOrg!: string | null;
  /**
   * `cptyAccount`: the customer's legal entity, the finest level, holding the balances in
   * different assets. Every credit and debit is made to this account.
   */
  readonly ledgerCptyAccount!: string | null;
  readonly status!: 'ACTIVE' | 'SUSPENDED' | 'CLOSED' | 'DELETED';
  /**
   * The balances Integral last reported for the account, one per currency, by currency. Empty
   * until a credit has settled or a refresh has run — and for a customer without an account.
   */
  readonly balances!: CustomerBalanceResponse[];
  readonly note!: string | null;
  readonly createdAt!: string;
  readonly updatedAt!: string;
}

export interface BalanceRow {
  readonly currency: string;
  readonly balance: string;
  readonly available: string;
  readonly as_of: Date;
  readonly source: string;
}

export interface CustomerRow {
  readonly customer_id: string;
  readonly customer_name: string;
  readonly ledger_provider: string | null;
  readonly ledger_cpty_org: string | null;
  readonly ledger_cpty_account: string | null;
  readonly status: string;
  readonly note: string | null;
  readonly created_at: Date;
  readonly updated_at: Date;
  /** Attached by the repository for the responses that show them. */
  readonly balances?: readonly BalanceRow[];
}

export function toCustomerResponse(row: CustomerRow): CustomerResponse {
  return {
    customerId: row.customer_id,
    name: row.customer_name,
    ledgerProvider: row.ledger_provider,
    ledgerCptyOrg: row.ledger_cpty_org,
    ledgerCptyAccount: row.ledger_cpty_account,
    status: row.status as CustomerResponse['status'],
    balances: (row.balances ?? []).map((b) => ({
      currency: b.currency,
      balance: formatAmount(b.balance),
      available: formatAmount(b.available),
      asOf: b.as_of.toISOString(),
      source: b.source as CustomerBalanceResponse['source'],
    })),
    note: row.note,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

/** What the new-customer form can fill in for the operator. */
export class LedgerDefaultsResponse {
  /**
   * The `provider`: the organisation that provides the exchange service — ours, the one the
   * RooRooEx broker user signs in to. Null until the RooRooEx connection has been set up.
   */
  readonly provider!: string | null;
}

/** The answer when a change was only asked for: a second person has to approve it first. */
export class PendingRequestResponse {
  readonly requestId!: string;
  readonly status!: 'PENDING';
}

/** One page of customers. */
/** The asset codes the customers' ledgers hold, with nothing about whose they are. */
export class LedgerAssetsResponse {
  /** Distinct, sorted. Exactly as Integral names them (`USD`, `BTC`). */
  readonly assets!: string[];
}

export class CustomerListResponse {
  readonly rows!: CustomerResponse[];
  /** How many customers match the filter, across all pages. */
  readonly total!: number;
}

/** How many customers are in each status, under the search. */
export class CustomerCountsResponse {
  readonly ACTIVE!: number;
  readonly SUSPENDED!: number;
  readonly CLOSED!: number;
  readonly DELETED!: number;
}

/** What a balance refresh did. */
export class BalanceRefreshResponse {
  /** Customer organisations asked about, one call each. */
  readonly organisations!: number;
  /** Our accounts Integral reported on. */
  readonly accounts!: number;
  /** Balances (one per currency) written. */
  readonly balances!: number;
  /** Organisations whose call failed, and why; the others were refreshed regardless. */
  readonly failures!: { readonly cptyOrg: string; readonly reason: string }[];
}

/** What a sync of the customers from RooRooEx did. */
export class CustomerSyncResponse {
  /** Customer organisations RooRooEx listed, each asked about once. */
  readonly organisations!: number;
  /** Accounts (legal entities) found under them. */
  readonly accounts!: number;
  /** Accounts that were not customers yet and now are. */
  readonly created!: number;
  /** Accounts whose customer is waiting for a second person's approval. */
  readonly requested!: number;
  /** Accounts that already were customers, of any status, and were left alone. */
  readonly existing!: number;
  /** Balances (one per currency) stored for the new customers. */
  readonly balances!: number;
  /** Accounts that could not become customers, and why. */
  readonly skipped!: {
    readonly cptyOrg: string;
    readonly cptyAccount: string;
    readonly reason: string;
  }[];
  /** Organisations whose balances could not be read, and why; the others were synced. */
  readonly failures!: { readonly cptyOrg: string; readonly reason: string }[];
}
