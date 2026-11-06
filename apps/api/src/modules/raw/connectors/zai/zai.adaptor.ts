import { Injectable } from '@nestjs/common';
import { ZAI_CHANNEL } from '@stp/shared';
import type { ChannelAdaptor, ConversionResult } from '../../channel-adaptor';
import type { UnifiedDepositMessage } from '../../unified-deposit-message';
import {
  asRecord,
  bothOrNeither,
  describe,
  missingFields,
  optional,
  toDate,
  trimmed,
} from '../../adaptors/support/fields';
import { minorUnitsToDecimal } from '../../adaptors/support/money';

/**
 * Reads Zai's `transactions` webhook (https://developer.hellozai.com/docs/webhooks).
 *
 * Only a completed deposit is converted: `type = deposit` and `state = successful`. Everything
 * else Zai sends on the same URL (pending states, payments, virtual-account and PayID status
 * changes, the creation-time test message) is valid and not a deposit, so it is IGNORED and the
 * original is kept.
 *
 * Payer details are present only for an NPP deposit made by PayID. A deposit to a virtual
 * account's BSB and number, a direct credit and a BPAY deposit carry `payin_details: null` or no
 * such field; the sender then stays empty and the deposit waits for an operator. Zai's
 * supplementary-data API can fill the gap for NPP, but this adaptor is pure and does not call it.
 *
 * Amounts arrive in the smallest unit (`100` = $1.00). Turning that into a decimal string is a
 * change of format, not of value, and is the one case where an adaptor does more than trim.
 *
 * zai-1: first version.
 */
@Injectable()
export class ZaiAdaptor implements ChannelAdaptor {
  readonly channelCode = ZAI_CHANNEL;
  readonly adaptorVersion = 'zai-1';

  convert(payload: unknown): ConversionResult {
    const root = asRecord(payload);
    if (!root) return failed(`payload must be an object, got ${describe(payload)}`);

    if (!('transactions' in root)) {
      return { outcome: 'IGNORED', reason: 'not a transactions event' };
    }
    const tx = asRecord(root['transactions']);
    if (!tx) return failed(`transactions must be an object, got ${describe(root['transactions'])}`);

    const type = optional(tx['type']);
    if (type !== 'deposit') {
      return { outcome: 'IGNORED', reason: 'a transaction that is not a deposit' };
    }
    const state = optional(tx['state']);
    if (state === null) return failed('state is required');
    if (state !== 'successful') {
      return { outcome: 'IGNORED', reason: 'a deposit that is not successful yet' };
    }

    const id = trimmed(tx['id']);
    const currency = trimmed(tx['currency']);
    const createdAt = tx['created_at'];
    const missing = missingFields({
      id,
      currency,
      amount: tx['amount'],
      created_at: createdAt,
    });
    if (missing.length > 0) return failed(`required fields missing: ${missing.join(', ')}`);

    const amount = minorUnitsToDecimal(tx['amount'], currency);
    if (amount === null) {
      return failed(
        'amount must be a positive whole number of minor units in a currency this adaptor knows ' +
          `(got ${describe(tx['amount'])} and currency ${describe(tx['currency'])})`,
      );
    }
    const occurredAt = toDate(createdAt);
    if (!occurredAt) return failed(`created_at must be a date, got ${describe(createdAt)}`);

    const details = asRecord(tx['payin_details']);
    const [institution, account] = bothOrNeither(
      optional(details?.['debtor_bsb']),
      optional(details?.['debtor_account']),
    );

    const message: UnifiedDepositMessage = {
      rail: 'FIAT',
      providerTxnId: id,
      currency,
      amount,
      feeAmount: null,
      providerStatus: state,
      occurredAt,
      senderAccountName: optional(details?.['debtor_name']),
      senderInstitutionCode: institution,
      senderAccountNumber: account,
      reference: optional(details?.['remittance_information']),
      receivingAccount: optional(tx['account_id']),
      senderAddress: null,
      network: null,
      txHash: null,
      memoTag: null,
      receivingAddress: null,
      note: null,
    };
    return { outcome: 'CONVERTED', message };
  }
}

const failed = (errorMessage: string): ConversionResult => ({
  outcome: 'PARSE_FAILED',
  errorMessage,
});
