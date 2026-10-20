import { Injectable } from '@nestjs/common';
import { EXTERNAL_TRANSACTION_ID } from '@stp/rooroo-ex-client';
import { isPositiveAmount, isValidAmount, MANUAL_CHANNEL } from '@stp/shared';
import type { ChannelAdaptor, ConversionContext, ConversionResult } from '../channel-adaptor';
import type { UnifiedDepositMessage } from '../unified-deposit-message';

/**
 * How far past the moment of receipt an arrival time may be. The console allows the same, so a
 * browser clock a little ahead of the server's is not an operator's mistake.
 */
const CLOCK_TOLERANCE_MS = 5 * 60 * 1000;

/**
 * The adaptor for deposits an operator types into the console.
 *
 * Unlike a webhook adaptor it reads a payload this system designed, so the mapping is direct.
 * It still validates everything, for two reasons: the console's own checks are a convenience
 * for the operator and not a guarantee, and the payload reaches here over HTTP where anything
 * can be sent.
 *
 * What it does NOT check: the FORMAT of the institution code and the account number. Those are
 * `customer.check_account_parts`'s job, the same function that normalises the whitelist, and a
 * second copy of the rule here would drift from it. It only checks that they come as a pair.
 */
@Injectable()
export class ManualAdaptor implements ChannelAdaptor {
  readonly channelCode = MANUAL_CHANNEL;

  /**
   * The guide, section 7. Bump this when the mapping below changes.
   *
   * manual-2: refuses an arrival time after the entry was received.
   * manual-3: the sender's bank account is an institution code + an account number, replacing
   * the per-format field groups.
   */
  readonly adaptorVersion = 'manual-3';

  convert(payload: unknown, context: ConversionContext): ConversionResult {
    const p = asRecord(payload);
    if (!p) return failed('payload is not an object');

    const rail = p['rail'];
    if (rail !== 'FIAT' && rail !== 'CRYPTO') {
      return failed(`rail must be FIAT or CRYPTO, got ${describe(rail)}`);
    }

    const providerTxnId = trimmed(p['transactionId']);
    if (!providerTxnId) return failed('transactionId is required');
    if (!EXTERNAL_TRANSACTION_ID.test(providerTxnId)) {
      return failed(
        'transactionId must be 1 to 64 letters, digits, underscore, dot or hyphen: it is sent to RooRooEx as the external transaction id',
      );
    }

    const currency = trimmed(p['currency']);
    if (!currency) return failed('currency is required');

    const amount = p['amount'];
    if (typeof amount !== 'string') {
      // A number here would already have lost precision before this line ran, so the type is
      // part of the check rather than something to coerce.
      return failed(`amount must be a decimal string, got ${describe(amount)}`);
    }
    if (!isPositiveAmount(amount)) {
      // Said separately from the type check: "amount must be a decimal string above zero, got
      // string" is what the combined message produced for an amount of '0', and it tells
      // whoever reads it nothing. The value is quoted because an amount is not sensitive and
      // seeing it is the fastest way to understand the complaint.
      return failed(`amount must be a decimal above zero, got "${amount}"`);
    }

    const feeAmount = optional(p['feeAmount']);
    if (feeAmount !== null && !isValidAmount(feeAmount)) {
      return failed(`feeAmount must be a decimal string or absent, got ${describe(feeAmount)}`);
    }

    const occurredAt = toDate(p['occurredAt']);
    if (!occurredAt) return failed(`occurredAt must be a date, got ${describe(p['occurredAt'])}`);
    if (occurredAt.getTime() > context.receivedAt.getTime() + CLOCK_TOLERANCE_MS) {
      // Usually a mistyped year. Nothing downstream would notice: `occurred_at` is never
      // compared with anything, so the wrong date would simply stand as the record of when the
      // money arrived.
      return failed(
        `occurredAt ${occurredAt.toISOString()} is after the entry was received ` +
          `(${context.receivedAt.toISOString()})`,
      );
    }

    const common = {
      rail,
      providerTxnId,
      currency,
      amount,
      feeAmount,
      occurredAt,
      /**
       * Not read from the payload. Only completed deposits are ever converted (adaptor spec
       * §3), so this says how the row was produced and is not the caller's to set — a console
       * bug or a crafted request must not be able to mark a deposit as pending.
       */
      providerStatus: 'COMPLETED',
      reference: optional(p['reference']),
      note: optional(p['note']),
    } as const;

    return rail === 'FIAT' ? this.fiat(p, common) : this.crypto(p, common);
  }

  private fiat(p: Record<string, unknown>, common: CommonFields): ConversionResult {
    // ck_txn_rail_fields: a fiat deposit cannot carry a receiving ADDRESS.
    if (optional(p['receivingAddress']) !== null) {
      return failed('a fiat deposit cannot have a receivingAddress');
    }

    // A number here would already have lost its leading zeros ("062000" → 62000), and `optional`
    // would read it as "not given": refuse it rather than store a deposit with no sender.
    for (const key of ['senderInstitutionCode', 'senderAccountNumber'] as const) {
      const given = p[key];
      if (given !== undefined && given !== null && typeof given !== 'string') {
        return failed(`${key} must be a string, got ${describe(given)}`);
      }
    }

    // Both or neither: an institution without an account number (or the reverse) identifies
    // nothing. Neither is allowed — the deposit is kept and goes to Waiting Confirm.
    const institution = optional(p['senderInstitutionCode']);
    const account = optional(p['senderAccountNumber']);
    if (institution !== null && account === null) {
      return failed('senderAccountNumber is required when senderInstitutionCode is given');
    }
    if (account !== null && institution === null) {
      return failed('senderInstitutionCode is required when senderAccountNumber is given');
    }

    return ok({
      ...common,
      senderAccountName: optional(p['senderAccountName']),
      senderInstitutionCode: institution,
      senderAccountNumber: account,
      receivingAccount: optional(p['receivingAccount']),
      senderAddress: null,
      network: null,
      txHash: null,
      memoTag: null,
      receivingAddress: null,
    });
  }

  private crypto(p: Record<string, unknown>, common: CommonFields): ConversionResult {
    // ck_txn_rail_fields: a crypto deposit cannot carry a receiving ACCOUNT.
    if (optional(p['receivingAccount']) !== null) {
      return failed('a crypto deposit cannot have a receivingAccount');
    }
    // ck_txn_fiat_fields: the sender's bank account is for fiat only.
    if (
      optional(p['senderInstitutionCode']) !== null ||
      optional(p['senderAccountNumber']) !== null
    ) {
      return failed('a crypto deposit cannot have a senderInstitutionCode or senderAccountNumber');
    }

    const network = optional(p['network']);
    const txHash = optional(p['txHash']);
    // ck_txn_crypto requires both. Without the hash there is no way to look the transfer up
    // on chain, which is the only thing that settles a dispute about a crypto deposit.
    if (!network) return failed('network is required for a crypto deposit');
    if (!txHash) return failed('txHash is required for a crypto deposit');

    return ok({
      ...common,
      senderAccountName: null,
      senderInstitutionCode: null,
      senderAccountNumber: null,
      receivingAccount: null,
      /**
       * Optional on purpose: decisions.md §3 says a crypto deposit with no sender address is
       * saved and goes to Waiting Confirm with NO_CUSTOMER_MATCH. Refusing it would lose a
       * real deposit.
       */
      senderAddress: optional(p['senderAddress']),
      // `deposit_transaction_network_check` requires network = upper(network), and the spec
      // says to store it upper case so it compares equal to the whitelist.
      network: network.toUpperCase(),
      txHash,
      memoTag: optional(p['memoTag']),
      receivingAddress: optional(p['receivingAddress']),
    });
  }
}

type CommonFields = Pick<
  UnifiedDepositMessage,
  | 'rail'
  | 'providerTxnId'
  | 'currency'
  | 'amount'
  | 'feeAmount'
  | 'occurredAt'
  | 'providerStatus'
  | 'reference'
  | 'note'
>;

const ok = (message: UnifiedDepositMessage): ConversionResult => ({
  outcome: 'CONVERTED',
  message,
});

const failed = (errorMessage: string): ConversionResult => ({
  outcome: 'PARSE_FAILED',
  errorMessage,
});

function asRecord(value: unknown): Record<string, unknown> | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

/** A required string, trimmed. Empty becomes empty, which callers treat as missing. */
function trimmed(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * An optional string: absent, null or blank all become null.
 *
 * '' in a text column would mean "the operator entered nothing", which is what null already
 * means — and two spellings of the same fact make every later query ask for both.
 */
function optional(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const t = value.trim();
  return t === '' ? null : t;
}

/** Accepts an ISO string or a Date. Rejects anything that parses to an invalid date. */
function toDate(value: unknown): Date | null {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (typeof value !== 'string' || value.trim() === '') return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/** For error messages: says what arrived without quoting a value that may be sensitive. */
function describe(value: unknown): string {
  if (value === null) return 'null';
  if (value === undefined) return 'nothing';
  return Array.isArray(value) ? 'an array' : typeof value;
}
