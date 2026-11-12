/**
 * The RooRooEx client: credit (上分) and debit (下分) a customer's ledger on Integral.
 *
 * These two methods are the whole public surface. Login, the second factor, the session token,
 * external transaction ids and the reading of Integral's answer are internal: no caller builds an
 * Integral URL, sees a token or an OTP, or decides what an answer means.
 *
 * A transfer never throws for its outcome. Whatever happened — applied, refused, unknown — is a
 * `TransferResult` the caller records. The one exception is `beforeSend` throwing, which aborts
 * the transfer before anything is sent and rethrows.
 */
export interface RooRooExClient {
  /** Credits `amount` to the ledger (Integral `depositAmount`). */
  deposit(request: TransferRequest, hooks?: TransferHooks): Promise<TransferResult>;
  /** Debits `amount` from the ledger (Integral `withdrawAmount`). */
  withdraw(request: TransferRequest, hooks?: TransferHooks): Promise<TransferResult>;
  /**
   * Asks Integral for a new, unique external transaction id (`getNewExternalTxId`). For the
   * console's "generate ID" button; a transfer does not need it, because it names its own.
   */
  newExternalTransactionId(): Promise<NewExternalId>;
  /**
   * Reads the balances of every legal entity under one customer organisation
   * (`cptyOrgAccountCcyBalances`). Read-only: moves nothing. For the Customers page's refresh,
   * which asks once per organisation and keeps only the accounts it knows. Never throws.
   */
  accountBalances(provider: string, cptyOrg: string): Promise<AccountBalancesResult>;
  /**
   * The customer organisations that hold anything with us (`counterparties/balances`, "Get All
   * Customers Balance"). Only the names are used: that answer is per organisation, from the
   * broker's side and without the legal entity, so it cannot say what an account holds — for that,
   * ask `accountBalances` for each organisation. Read-only. Never throws.
   */
  customerOrgs(): Promise<CustomerOrgsResult>;
  /**
   * The deposit and withdrawal events Integral holds for one legal entity (`accountEvents`), every
   * currency unless one is given, from `fromDate` (a `yyyy-MM-dd`) on. All pages are read. Read-only:
   * moves nothing. Never throws. See `account-events.ts`.
   */
  accountEvents(query: AccountEventsQuery): Promise<AccountEventsResult>;
}

/** What to ask `accountEvents` for. `currency`, `fromDate` and `toDate` are optional. */
export interface AccountEventsQuery {
  readonly ledger: Ledger;
  readonly currency?: string;
  /** Inclusive, `yyyy-MM-dd`. */
  readonly fromDate?: string;
  /** Inclusive, `yyyy-MM-dd`. */
  readonly toDate?: string;
}

/**
 * One deposit or withdrawal as Integral records it. `amount` has Integral's sign (negative for a
 * withdrawal); `balance` is from the BROKER's side (a customer deposit makes it more negative), the
 * opposite of every other balance here, so it must not be mixed with them. Both are decimal strings.
 */
export interface AccountEvent {
  readonly eventType: 'Deposit' | 'Withdraw';
  /** Integral's own id for the event: its key. */
  readonly transactionId: string;
  readonly ticket: string | null;
  /** What ties the event to a transaction of ours: the id we sent as `externalTransactionId`. */
  readonly externalTransactionId: string | null;
  readonly notes: string | null;
  /** The Integral user who made it (the event's `user`). */
  readonly user: string | null;
  readonly createdDate: Date;
  readonly amount: string;
  readonly balance: string;
  readonly currency: string;
}

/**
 * Every event of the query, or why there are none. `evidence` is the call of the LAST page: the
 * client cannot know which event a caller cares about, so a caller that must keep proof that the
 * query ran stores that call and finds its event in `events`.
 */
export type AccountEventsResult =
  | { readonly ok: true; readonly events: readonly AccountEvent[]; readonly evidence: CallRecord }
  | { readonly ok: false; readonly reason: string };

/** The customer organisations Integral lists, or why there are none. */
export type CustomerOrgsResult =
  | { readonly ok: true; readonly orgs: readonly string[] }
  | { readonly ok: false; readonly reason: string };

/** The balances of one organisation's legal entities, or why there are none. */
export type AccountBalancesResult =
  | {
      readonly ok: true;
      /** When the call was made: the "as of" of every figure in it. */
      readonly asOf: Date;
      readonly accounts: readonly AccountBalances[];
    }
  | { readonly ok: false; readonly reason: string };

/** One legal entity's balances, one per currency. */
export interface AccountBalances {
  readonly ledger: Ledger;
  readonly balances: readonly CurrencyBalance[];
}

/**
 * Decimal strings from the customer's side, as in a transfer answer: positive is what the
 * customer holds. `available` is `balance` less holds.
 */
export interface CurrencyBalance {
  readonly currency: string;
  readonly balance: string;
  readonly available: string;
}

/** An id from Integral, or why there is none. Never throws. */
export type NewExternalId =
  { readonly ok: true; readonly id: string } | { readonly ok: false; readonly reason: string };

/**
 * What an external transaction id may look like: letters, digits, underscore, dot and hyphen, up to
 * 64. Integral documents it only as "a unique string" and has accepted numeric ids, words such as
 * `SelfDefnedID` and UUIDs; this is the set known to be safe, and is checked BEFORE anything is
 * sent so a transaction number Integral might read differently never reaches it.
 */
export const EXTERNAL_TRANSACTION_ID = /^[A-Za-z0-9_.-]{1,64}$/;

/**
 * Where a customer is located on Integral, by three fields. Every credit and debit names all
 * three; the account is the last one.
 *
 *   provider     the organisation that provides the exchange service — ours
 *   cptyOrg      the customer's organisation, which can have several legal entities
 *   cptyAccount  the legal entity: the finest level, holding the balances in different assets
 */
export interface Ledger {
  readonly provider: string;
  readonly cptyOrg: string;
  readonly cptyAccount: string;
}

export interface TransferRequest {
  readonly ledger: Ledger;
  /** Integral's currency code (`USD`, `ETH`), not the channel's spelling. */
  readonly currency: string;
  /** A decimal string. Never a number. */
  readonly amount: string;
  /**
   * Our reference for this transfer; for a deposit credit, its `txn_id`. Integral's `ticket` is
   * made from it (`integralTicket`), not copied: Integral refuses a ticket as long as a UUID.
   */
  readonly reference: string;
  /** Free text for Integral's `notes`. */
  readonly notes?: string;
  /**
   * The external transaction id to send: Integral's unique reference for this movement, and what
   * makes sending it twice safe — a repeat is refused as a duplicate rather than booked again.
   * For a deposit credit it is the deposit's own transaction number. When none is given the client
   * asks Integral for a new one (`getNewExternalTxId`).
   */
  readonly externalTransactionId?: string;
}

export interface TransferHooks {
  /**
   * Called once the external transaction id is known and BEFORE the transfer is sent.
   *
   * This is where the caller commits "attempt N, external id X, is about to be sent", so a crash
   * during the call leaves a record of a transfer whose outcome must be checked rather than
   * nothing at all. Throwing aborts the transfer: nothing is sent, and the error is rethrown.
   */
  readonly beforeSend?: (externalTransactionId: string) => Promise<void>;
}

/** One HTTP call that moved or verified money, as the caller should log it. */
export interface CallRecord {
  /**
   * TRANSFER is `depositAmount` / `withdrawAmount`. CONFIRM is a separate verification call; the
   * client makes none today, because Integral's answer to the transfer is itself the confirmation.
   * QUERY is `accountEvents`, read to find out whether a transfer happened.
   */
  readonly kind: 'TRANSFER' | 'CONFIRM' | 'QUERY';
  /** The path called, without host or query string. */
  readonly endpoint: string;
  /** The request as sent, minus the password hash and the OTP. */
  readonly request: Record<string, unknown>;
  /** The parsed response body, or null when none arrived. */
  readonly response: unknown;
  readonly httpStatus: number | null;
  /** SUCCESS; RETRYABLE when the outcome is unknown; FATAL when refused or not sent. */
  readonly result: 'SUCCESS' | 'RETRYABLE' | 'FATAL';
  /** Null exactly when `result` is SUCCESS. Never contains a secret. */
  readonly error: string | null;
  readonly calledAt: Date;
  readonly durationMs: number;
}

/** A transfer as Integral's own answer shows it. */
export interface ConfirmedTransfer {
  readonly ledger: Ledger;
  /** The currency code Integral booked the transfer in. */
  readonly currency: string;
  /**
   * A decimal string. Integral does not echo the amount, so for a transfer answer this is the
   * amount that was sent and accepted — it can show a currency difference, never an amount one.
   */
  readonly amount: string;
  /** The `ticket` Integral reported back, if it reported one. It does not echo it today. */
  readonly ticket: string | null;
  /**
   * Integral's own id for the transfer (`transactionId`), if it reported one. This is the key a
   * credit is known by on our side. It has no relation to the `externalTransactionId` we chose.
   */
  readonly eventId: string | null;
  /** The ledger's balance after the transfer, as a decimal string, if Integral reported one. */
  readonly balance: string | null;
  /** The ledger's available balance after the transfer, if Integral reported one. */
  readonly available: string | null;
  readonly occurredAt: Date | null;
  /** The record exactly as Integral returned it. */
  readonly raw: unknown;
}

interface ResultBase {
  /** Every money-moving or verifying call made, in order, for the caller's call log. */
  readonly calls: readonly CallRecord[];
}

export type TransferResult =
  /** Applied, and Integral's own answer carries its transaction id and the currency booked. */
  | (ResultBase & {
      readonly outcome: 'CONFIRMED';
      readonly externalTransactionId: string;
      readonly confirmed: ConfirmedTransfer;
    })
  /** Integral said OK but gave no transaction id to confirm it by. Never resend. */
  | (ResultBase & {
      readonly outcome: 'APPLIED_UNCONFIRMED';
      readonly externalTransactionId: string;
      readonly reason: string;
    })
  /** Integral refused it. Nothing moved. */
  | (ResultBase & {
      readonly outcome: 'REJECTED';
      readonly externalTransactionId: string;
      readonly reason: string;
    })
  /** No answer, or a 5xx: it may or may not have been applied. Never resend blindly. */
  | (ResultBase & {
      readonly outcome: 'UNKNOWN';
      readonly externalTransactionId: string;
      readonly reason: string;
    })
  /** Stopped before the transfer was sent (sign-in failed, no transaction id). Nothing moved. */
  | (ResultBase & {
      readonly outcome: 'NOT_SENT';
      readonly externalTransactionId: string | null;
      readonly reason: string;
    });

/**
 * The `ticket` Integral is sent for a transfer: `STP-` and the last eight letters or digits of
 * our reference, e.g. `STP-29a973429c6e`'s tail → `STP-973429c6`.
 *
 * Integral refuses a full UUID (`Account.ValidationError.Invalid.TicketId`, seen on UAT
 * 2026-10-14) and documents the field only as "ticket or operational reference", with `T-1001` as
 * its example; the Balance Ops system has always sent tickets like `BOPS-DEP-17`. This stays at
 * that size. It is a label for a person looking at Integral's history, not a key — nothing here
 * reads it back, and Integral does not require it to be unique. The key is the external
 * transaction id, recorded with the full `txn_id` on our call log, which is where a ticket is
 * traced back from: its tail is the end of the deposit's `txn_id` (UUIDv7: the random part).
 */
export function integralTicket(reference: string): string {
  const tail = reference.replace(/[^A-Za-z0-9]/g, '').slice(-8);
  return `STP-${tail}`;
}

/** What one part of a ledger may contain. `/` is the separator, so it is never allowed. */
export const LEDGER_PART = /^[A-Za-z0-9_.-]{1,64}$/;
