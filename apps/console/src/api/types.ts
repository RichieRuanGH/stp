import type { RiskState } from './risk';
import type { DepositStatus, WaitingConfirmReason } from '@stp/shared';

/**
 * Field types mirroring the design's unified deposit structure
 * (`docs/design/specs/adaptor-unified-deposit-message.md`, `stp.deposit_transaction`),
 * mapped from the database's snake_case to camelCase at this boundary per
 * developer-guide §4.
 *
 * EVERY AMOUNT IS A STRING. `decisions.md` and `CLAUDE.md` both require amounts never be
 * floats or rounded; typing one as `number` here is all it takes to lose precision silently
 * on a numeric(38,18). `amount-safety.test.ts` asserts this alias stays a string.
 */
export type Money = string;

export type DepositKind = 'FIAT' | 'CRYPTO';

export type Deposit = {
  /** Our internal id. Used for selection and links, never shown as "the transaction number". */
  readonly txnId: string;
  /**
   * When the money arrived, as the channel or the operator reported it. Distinct from
   * `receivedAt`, which is when this system heard about it — for a manual entry those can be
   * days apart.
   */
  readonly occurredAt: string;
  /**
   * The number the operator typed, or the provider sent — `BCB-2026-100481`, not a UUID.
   *
   * Added after seeing the live page render `txnId` in the "Transaction no" column: an
   * operator who entered a reference has to see that reference, or they cannot tell whether
   * the row in front of them is the deposit they entered.
   */
  readonly providerTxnId: string;
  readonly receivedAt: string;
  readonly channel: string;
  readonly kind: DepositKind;
  /** Exactly as the channel sent it. No format check, no reference list. decisions.md §3. */
  readonly asset: string;
  /** Gross. The fee is NOT deducted. decisions.md §3. */
  readonly grossAmount: Money;
  readonly fee: Money | null;
  readonly senderDisplay: string;
  /** Stored for tracing, never matched. decisions.md §4. */
  readonly reference: string | null;
  readonly network: string | null;
  /**
   * The end of a crypto deposit's transaction hash, already masked by the API (`****c09b`).
   * Null for fiat. Shown as given; the full hash is not something this view receives.
   */
  readonly txHashDisplay: string | null;
  /** Who typed a manual deposit in. Null for a deposit a channel pushed. */
  readonly enteredBy: string | null;
  /** The note left when the deposit was entered. */
  readonly note: string | null;
  readonly customerName: string | null;
  readonly customerId: string | null;
  /** Integral's `transactionId` for the credit; null until the deposit has been credited. */
  readonly rooRooTransactionId: string | null;
  readonly status: DepositStatus;
  readonly waitingReason: WaitingConfirmReason | null;
  readonly ageMinutes: number;
};

export type DepositQuery = {
  readonly status: DepositStatus | 'all';
  /**
   * Waiting Confirm reason. Filtered by the API, not in the browser: the list is paginated,
   * so filtering one page locally would give wrong counts and hide matching rows.
   */
  readonly reason: WaitingConfirmReason | null;
  readonly search: string;
  readonly channel: string;
  readonly kind: DepositKind | '';
  /** Only deposits whose risk review is in this state. Absent = no filter. */
  readonly riskState?: RiskState | '' | undefined;
  /** Rows before the page asked for. Absent = the first page. */
  readonly offset?: number | undefined;
};

export type ManualDepositInput = {
  /** Always 'MANUAL' this phase. The channel is fixed, not chosen. decisions.md §1. */
  readonly channel: 'MANUAL';
  readonly kind: DepositKind;
  /**
   * The duplicate key on MANUAL. A repeat returns 409 DUPLICATE_TRANSACTION_ID and stores
   * nothing. The DB check ignores letter case (DB v0.7), but the value is stored as entered.
   */
  readonly transactionId: string;
  readonly asset: string;
  readonly grossAmount: Money;
  readonly fee: Money | null;
  /**
   * When the deposit arrived, as an ISO-8601 string. Distinct from when it was entered: an
   * operator types a deposit from a statement hours or days after the money moved. (The list
   * sorts and ages by `receivedAt`, the time this system heard about it.)
   */
  readonly occurredAt: string;
  /**
   * The sender's account, CHOSEN from the whitelist: the API fills the institution code and
   * account number (fiat) or the network, address and memo (crypto) from that entry, so the
   * console never needs a full account number. When set, the typed sender fields below stay null.
   */
  readonly whitelistEntryId: string | null;
  /**
   * The sender's bank account, fiat only, when typed instead of chosen: the institution code and the account number at it,
   * as typed. The database normalises them. Both or neither.
   */
  readonly senderInstitutionCode: string | null;
  readonly senderAccountNumber: string | null;
  readonly reference: string | null;
  /**
   * The account holder's name, fiat only. The deposit list shows it as the payer, and for a
   * fiat deposit nothing else can stand in: the account number is masked.
   */
  readonly senderAccountName: string | null;
  /** Why this was entered by hand. Stored on the deposit's first status-history row. */
  readonly note: string | null;
  readonly network: string | null;
  /** Required for crypto (`ck_txn_crypto`): the only way to look the transfer up on chain. */
  readonly txHash: string | null;
  readonly senderAddress: string | null;
  readonly tag: string | null;
  readonly receivingAccount: string | null;
};

export type CustomerStatus = 'ACTIVE' | 'SUSPENDED' | 'CLOSED' | 'DELETED';

/** One currency of a customer's balance on RooRooEx, as last read. Decimal strings. */
export type CustomerBalance = {
  readonly currency: string;
  readonly balance: Money;
  /** `balance` less what is on hold. */
  readonly available: Money;
  /** When RooRooEx reported it. */
  readonly asOf: string;
  /** From the answer to a credit or a debit, or from a refresh. */
  readonly source: 'DEPOSIT' | 'WITHDRAWAL' | 'REFRESH';
};

export type Customer = {
  readonly customerId: string;
  readonly name: string;
  /**
   * Where this customer is located on RooRooEx (Integral): three fields, unique together. A
   * customer created before they existed has none (null), and cannot be credited until given them.
   *
   * `provider`: the organisation that provides the exchange service, i.e. us.
   */
  readonly ledgerProvider: string | null;
  /** `cptyOrg`: the customer's organisation, which can have several legal entities. */
  readonly ledgerCptyOrg: string | null;
  /**
   * `cptyAccount`: the customer's legal entity — the finest level, holding the balances in
   * different assets. Every credit and debit is made to this account.
   */
  readonly ledgerCptyAccount: string | null;
  readonly status: CustomerStatus;
  /** The balances RooRooEx last reported for the account, by currency. Empty until it has. */
  readonly balances: readonly CustomerBalance[];
  /** The one extra free-text field a customer has. decisions.md §5. */
  readonly note: string | null;
};

export type WhitelistEntryKind = 'BANK' | 'CRYPTO';
export type WhitelistStatus = 'ACTIVE' | 'DISABLED';

export type WhitelistEntry = {
  readonly entryId: string;
  readonly customerId: string;
  readonly customerName: string;
  /** Operator-facing name, e.g. "CBA main account". NOT NULL in customer.whitelist_entry. */
  readonly label: string;
  /** Same spelling as the channel's webhook, e.g. AUD, USDT_ERC20. NOT NULL in the schema. */
  readonly currency: string;
  /** Frozen after creation. decisions.md §4. */
  readonly entryType: WhitelistEntryKind;
  /**
   * A bank account's institution code (BSB, sort code, routing number, BIC…), normalised by the
   * database. Null on a crypto entry. Readable in full: it names a bank, not an account.
   */
  readonly institutionCode: string | null;
  /**
   * A bank account's number at that institution, in full (not masked since 2026-10-15): an
   * operator choosing between accounts has to be able to tell them apart. Null on a crypto entry.
   */
  readonly accountNumber: string | null;
  /** The account HOLDER's name. Not masked — it is who the money came from, not a credential. */
  readonly accountName: string | null;
  readonly address: string | null;
  readonly network: string | null;
  readonly tag: string | null;
  /** Why this account is used although another customer uses it too; null when it is not shared. */
  readonly sharedAccountReason?: string | null;
  readonly status: WhitelistStatus;
  readonly note: string | null;
};

// ---- withdrawals ----------------------------------------------------------------------------

/** One currency of a customer's RooRooEx account, as the entry page shows it. Amounts are strings. */
export type BalanceFigures = {
  readonly currency: string;
  readonly roorooBalance: string;
  readonly roorooAvailable: string;
  /** What this customer's unfinished withdrawals have already claimed. */
  readonly reserved: string;
  /** The most that may be withdrawn now: available less reserved. */
  readonly withdrawable: string;
  readonly asOf: string;
};

/** The operator's visit to one customer: the lock they hold and the live balance. */
export type EntrySession = {
  readonly sessionToken: string;
  readonly expiresAt: string;
  readonly hardExpiresAt: string;
  readonly figures: readonly BalanceFigures[];
};

/** A customer someone else is entering a withdrawal for. */
export type EntryLock = {
  readonly customerId: string;
  readonly heldByName: string;
  readonly acquiredAt: string;
  readonly renewedAt: string;
};

export type ManualWithdrawalInput = {
  readonly customerId: string;
  readonly transactionId: string;
  readonly currency: string;
  readonly amount: string;
  readonly note?: string | undefined;
};

export type WithdrawalStatus = 'PENDING' | 'PROCESSING' | 'DONE' | 'FAILED' | 'NEEDS_REVIEW';

export type Withdrawal = {
  readonly withdrawalId: string;
  readonly externalTransactionId: string;
  readonly customerId: string;
  readonly customerName: string;
  readonly currency: string;
  readonly amount: string;
  readonly note: string | null;
  readonly status: WithdrawalStatus;
  readonly failureReason: string | null;
  readonly roorooTransactionId: string | null;
  readonly balanceAfter: string | null;
  readonly availableAfter: string | null;
  readonly roorooAvailableAtEntry: string;
  readonly reservedAtEntry: string;
  readonly checkedAt: string;
  readonly enteredByName: string;
  readonly resolvedByName: string | null;
  readonly resolvedAt: string | null;
  readonly resolutionNote: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
};

export type WithdrawalHistoryEntry = {
  readonly fromStatus: string | null;
  readonly toStatus: string;
  readonly changedByName: string;
  readonly reason: string | null;
  readonly changedAt: string;
};

export type WithdrawalCall = {
  readonly attemptNo: number;
  readonly result: 'SUCCESS' | 'RETRYABLE' | 'FATAL';
  readonly httpStatus: number | null;
  readonly errorMessage: string | null;
  readonly durationMs: number;
  readonly calledAt: string;
};

export type WithdrawalDetail = {
  readonly withdrawal: Withdrawal;
  readonly history: readonly WithdrawalHistoryEntry[];
  readonly calls: readonly WithdrawalCall[];
};

export type WithdrawalQuery = {
  readonly status: WithdrawalStatus | 'all';
  readonly search: string;
  /** Only withdrawals whose risk review is in this state. Absent = no filter. */
  readonly riskState?: RiskState | '' | undefined;
  readonly offset?: number | undefined;
};

export type ResolveWithdrawalInput = {
  readonly outcome: 'DEBITED' | 'NOT_DEBITED';
  readonly note: string;
  readonly roorooTransactionId?: string | undefined;
};
