import type { DepositStatus, WaitingConfirmReason } from '@stp/shared';
import type { RematchOutcome } from '../stp/resolve.service';
import type { StageCounts } from './deposits.repository';
import type { DepositPage } from './deposits.service';

/**
 * What the console's `Deposit` type expects, built from a database row.
 *
 * The mapping lives here rather than in a controller because two of its rules are easy to get
 * wrong and neither is visible from a route: what an amount looks like, and which of the two
 * transaction identifiers a person should see.
 */
export class DepositResponse {
  /** Our internal id. Used for links and actions, not shown as "the transaction number". */
  readonly txnId!: string;
  /**
   * The provider's or the operator's transaction number — `BCB-2026-100481`, not a UUID.
   *
   * Added after a real-data check showed the console's "Transaction no" column rendering the
   * internal UUID: an operator who typed a reference must see that reference, or they cannot
   * tell whether the deposit they are looking at is the one they entered.
   */
  readonly providerTxnId!: string;
  readonly receivedAt!: string;
  readonly occurredAt!: string;
  readonly channel!: string;
  readonly kind!: 'FIAT' | 'CRYPTO';
  readonly asset!: string;
  readonly grossAmount!: string;
  readonly fee!: string | null;
  readonly senderDisplay!: string;
  readonly reference!: string | null;
  readonly network!: string | null;
  /**
   * The last four characters of a crypto deposit's transaction hash; null for fiat.
   *
   * Masked like the sender address, and for the same reason: on a public chain the full hash
   * leads straight to that address. Enough to tell two deposits apart, or to match the hash a
   * client sent. Showing all of it is a permission-and-audit decision, as for the whitelist.
   */
  readonly txHashDisplay!: string | null;
  /** Who typed a manual deposit in; null for a deposit a channel pushed. */
  readonly enteredBy!: string | null;
  /** The note left when the deposit was entered, from its first status-history row. */
  readonly note!: string | null;
  readonly customerName!: string | null;
  readonly customerId!: string | null;
  /**
   * The `transactionId` Integral answered with when it credited this deposit; null until it has.
   * Shown on Done deposits: it is the number to quote when asking Integral about the credit.
   */
  readonly rooRooTransactionId!: string | null;
  readonly status!: DepositStatus;
  readonly waitingReason!: WaitingConfirmReason | null;
  readonly ageMinutes!: number;
}

export interface DepositRow {
  readonly txn_id: string;
  readonly provider_txn_id: string;
  readonly received_at: Date;
  readonly occurred_at: Date;
  readonly channel_code: string;
  readonly rail: string;
  readonly currency: string;
  readonly amount: string;
  readonly fee_amount: string | null;
  readonly sender_account_name: string | null;
  readonly sender_address: string | null;
  readonly reference: string | null;
  readonly network: string | null;
  readonly customer_name: string | null;
  readonly customer_id: string | null;
  readonly rooroo_transaction_id: string | null;
  readonly status: string;
  readonly wc_reason: string | null;
  readonly tx_hash: string | null;
  /** `iam.user_account.display_name` of `raw.raw_message.entered_by`. */
  readonly entered_by_name: string | null;
  readonly entry_note: string | null;
}

/** The last four characters, enough to recognise and not enough to reuse (guide section 11). */
function maskedTail(value: string): string {
  return `****${value.slice(-4)}`;
}

/**
 * Trims the trailing zeros `numeric(38,18)` returns, without changing the value.
 *
 * PostgreSQL returns 48250.00 from that column as "48250.000000000000000000", and the console
 * renders whatever it is given — a real-data check showed exactly that on screen. Dropping
 * trailing zeros after the point is not rounding: "48250.00" and "48250.000000000000000000"
 * are the same number, and the string stays a string the whole way, so the money rule in
 * `CLAUDE.md` holds.
 *
 * Two decimal places are kept at minimum, because an amount of money reads wrong without them.
 */
export function formatAmount(raw: string): string {
  if (!raw.includes('.')) return `${raw}.00`;
  const [whole = '0', fraction = ''] = raw.split('.');
  const trimmed = fraction.replace(/0+$/, '');
  return `${whole}.${trimmed.padEnd(2, '0')}`;
}

/**
 * How the sender is shown in a list.
 *
 * The account name when the channel sent one; otherwise the last four characters of the
 * address, which is enough to recognise and not enough to reuse (guide section 11). Never the
 * account number: the full details are behind the audited reveal.
 */
export function senderDisplay(row: DepositRow): string {
  if (row.sender_account_name?.trim()) return row.sender_account_name.trim();
  if (row.sender_address) return maskedTail(row.sender_address);
  return '—';
}

export function toDepositResponse(row: DepositRow, now: Date = new Date()): DepositResponse {
  return {
    txnId: row.txn_id,
    providerTxnId: row.provider_txn_id,
    receivedAt: row.received_at.toISOString(),
    occurredAt: row.occurred_at.toISOString(),
    channel: row.channel_code,
    kind: row.rail as 'FIAT' | 'CRYPTO',
    asset: row.currency,
    grossAmount: formatAmount(row.amount),
    fee: row.fee_amount === null ? null : formatAmount(row.fee_amount),
    senderDisplay: senderDisplay(row),
    reference: row.reference,
    network: row.network,
    txHashDisplay: row.tx_hash ? maskedTail(row.tx_hash) : null,
    enteredBy: row.entered_by_name,
    note: row.entry_note,
    customerName: row.customer_name,
    customerId: row.customer_id,
    rooRooTransactionId: row.rooroo_transaction_id,
    status: row.status as DepositStatus,
    waitingReason: row.wc_reason as WaitingConfirmReason | null,
    ageMinutes: Math.max(0, Math.floor((now.getTime() - row.received_at.getTime()) / 60000)),
  };
}

/** What `POST /deposits/manual` answers: the deposit, and the message it was converted from. */
export class ManualEntryResponse extends DepositResponse {
  /** `raw.raw_message.raw_message_id`. A bigint, carried as a string. */
  readonly rawMessageId!: string;
}

/** The answer when a manual confirmation was only asked for. */
export class CreditConfirmRequestedResponse {
  readonly txnId!: string;
  readonly requestId!: string;
  readonly status!: 'PENDING';
}

/** One page of deposits. */
export class DepositListResponse implements DepositPage {
  readonly rows!: DepositResponse[];
  /** How many deposits match the filter, across all pages. */
  readonly total!: number;
}

/** One channel, for the channel filter. */
export class ChannelResponse {
  readonly channelCode!: string;
  readonly channelName!: string;
  /** ACTIVE or INACTIVE. A switched-off channel is still listed: its deposits are still there. */
  readonly status!: string;
}

/** The counts behind the stage pipeline. */
export class StageCountsResponse implements StageCounts {
  readonly NEW!: number;
  readonly PROCESSING!: number;
  readonly WAITING_CONFIRM!: number;
  readonly DONE!: number;
  readonly FAILED!: number;
  /** Waiting Confirm reason → count. A reason with no deposits is absent. */
  readonly byReason!: Record<string, number>;
}

/** What a re-match decided. */
export class RematchOutcomeResponse implements RematchOutcome {
  readonly txnId!: string;
  readonly result!: 'MATCHED' | 'NO_MATCH' | 'MULTIPLE_CUSTOMERS' | 'CUSTOMER_SUSPENDED';
  /** PROCESSING when matched (crediting is the next step), WAITING_CONFIRM otherwise. */
  readonly status!: 'PROCESSING' | 'WAITING_CONFIRM';
  /** What it is waiting on now. Null when it matched. */
  readonly reason!: WaitingConfirmReason | null;
}

/** What `POST /deposits/:txnId/fail` answers. */
export class MarkFailedResponse {
  readonly txnId!: string;
  readonly status!: 'FAILED';
}

/** The customer a waiting deposit is matched to. */
export class ResolutionCustomerResponse {
  readonly customerId!: string;
  readonly name!: string;
  readonly status!: string;
  /** The customer's RooRooEx account; all null when it has none. */
  readonly ledgerProvider!: string | null;
  readonly ledgerCptyOrg!: string | null;
  readonly ledgerCptyAccount!: string | null;
}

/** A customer the latest match looked at. */
export class ResolutionCandidateResponse {
  readonly customerId!: string;
  readonly name!: string;
  readonly status!: string;
  readonly hasAccount!: boolean;
}

/** What the credit attempts of a RooRoo-failed deposit left behind. */
export class ResolutionFailureResponse {
  /**
   * NOT_READY: nothing was sent, something is not usable yet (see `problems`).
   * NOT_SENT: stopped before sending; nothing moved.
   * REFUSED: Integral answered with an error (`errorCode`); nothing moved.
   * UNKNOWN: no usable answer; it may or may not have been credited.
   * CREDITED: Integral accepted it but no transaction id came back.
   */
  readonly kind!: 'NOT_READY' | 'NOT_SENT' | 'REFUSED' | 'UNKNOWN' | 'CREDITED';
  readonly errorCode!: string | null;
  readonly message!: string | null;
  /** What was sent to Integral as the external transaction id. */
  readonly externalTransactionId!: string;
  readonly attempts!: number;
  readonly problems!: ('NO_ACCOUNT' | 'NO_CURRENCY_MAP' | 'BAD_AMOUNT')[];
}

/** What is wrong with a waiting deposit and what can be done about it. */
export class ResolutionResponse {
  readonly txnId!: string;
  readonly status!: string;
  readonly reason!: WaitingConfirmReason | null;
  readonly note!: string | null;
  readonly customer!: ResolutionCustomerResponse | null;
  readonly candidates!: ResolutionCandidateResponse[];
  readonly failure!: ResolutionFailureResponse | null;
}

/** Where a deposit stood after a retry. */
export class RetryOutcomeResponse {
  readonly txnId!: string;
  readonly status!: string;
  readonly reason!: string | null;
}

/** The asset and amount after a correction. */
export class EditDepositResponse {
  readonly asset!: string;
  readonly grossAmount!: string;
}

/** A sender's account in full, for an operator who may see it. */
export class SenderDetailsResponse {
  readonly kind!: 'FIAT' | 'CRYPTO';
  readonly currency!: string;
  readonly accountName!: string | null;
  readonly institutionCode!: string | null;
  readonly accountNumber!: string | null;
  readonly address!: string | null;
  readonly network!: string | null;
  readonly memoTag!: string | null;
}

/** The whitelist entry made from a deposit's sender. */
export class WhitelistSenderResponse {
  /** The entry, when it was made. */
  readonly entryId?: string;
  /** The request, when adding it needs a second person: nothing is on the whitelist yet. */
  readonly requestId?: string;
}

/** One line of a deposit's history. */
export class HistoryEntryResponse {
  readonly at!: string;
  /** STATUS: a change of status. ROOROO: a call to RooRooEx. APPROVAL: a request, or its decision. */
  readonly kind!: 'STATUS' | 'ROOROO' | 'APPROVAL';
  /**
   * STATUS: where it came from (null for the first row) and where it went. APPROVAL: `to` is
   * REQUESTED, APPROVED, REJECTED or CANCELLED, and `reason` names the kind of request.
   */
  readonly from!: string | null;
  readonly to!: string | null;
  /** STATUS: why it is waiting, when it moved to WAITING_CONFIRM. */
  readonly reason!: string | null;
  /** ROOROO: SUCCESS, FATAL (refused or not sent) or RETRYABLE (no usable answer). */
  readonly callResult!: string | null;
  /** ROOROO: the attempt number. */
  readonly attempt!: number | null;
  /** Who did it: a name, or "System". */
  readonly actor!: string;
  /** The note, or for a RooRoo call what it answered. */
  readonly note!: string | null;
}
