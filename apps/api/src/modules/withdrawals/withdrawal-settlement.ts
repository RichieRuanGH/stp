import type { TransferResult } from '@stp/rooroo-ex-client';

/** What an order becomes once RooRooEx has answered (or not). */
export type Settlement =
  | {
      readonly status: 'DONE';
      readonly roorooTransactionId: string | null;
      readonly balanceAfter: string | null;
      readonly availableAfter: string | null;
    }
  | { readonly status: 'FAILED'; readonly reason: string }
  | { readonly status: 'NEEDS_REVIEW'; readonly reason: string };

/**
 * The one place an answer from RooRooEx is turned into a status.
 *
 * Only a refusal, or a transfer that was never sent, is FAILED, because only then is it known that
 * nothing was debited. Everything uncertain is NEEDS_REVIEW, which is never resent: a second
 * `withdrawAmount` for an order whose first outcome is unknown can debit the customer twice.
 */
export function settlementOf(
  result: TransferResult,
  requested: { readonly currency: string },
): Settlement {
  switch (result.outcome) {
    case 'CONFIRMED': {
      const booked = result.confirmed.currency;
      if (booked !== requested.currency) {
        return {
          status: 'NEEDS_REVIEW',
          reason:
            `RooRooEx confirmed a debit, but booked it in ${booked} and not in ${requested.currency}. ` +
            'Check Integral, then resolve it in the console.',
        };
      }
      return {
        status: 'DONE',
        roorooTransactionId: result.confirmed.eventId,
        balanceAfter: result.confirmed.balance,
        availableAfter: result.confirmed.available,
      };
    }
    case 'REJECTED':
      return { status: 'FAILED', reason: `${result.reason}. The customer was not debited.` };
    case 'NOT_SENT':
      return {
        status: 'FAILED',
        reason: `Not sent to RooRooEx (${result.reason}). The customer was not debited.`,
      };
    case 'APPLIED_UNCONFIRMED':
      return {
        status: 'NEEDS_REVIEW',
        reason:
          'RooRooEx accepted the debit but returned no transaction id, so it may have been debited. ' +
          'Check Integral, then resolve it in the console.',
      };
    case 'UNKNOWN':
      return {
        status: 'NEEDS_REVIEW',
        reason:
          `No answer from RooRooEx (${result.reason}); the customer may have been debited. ` +
          'Check Integral, then resolve it in the console; do not enter it again.',
      };
  }
}
