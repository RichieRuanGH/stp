import type { TransferResult } from '@stp/rooroo-ex-client';
import { withdrawalDisagreement } from '../history-events/event-agreement';
import type { EventLookup } from '../history-events/transfer-event-lookup.service';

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

/**
 * What an order becomes when its answer never arrived and Integral's events were read for its
 * external transaction id.
 *
 * Only an event that is a Withdraw, in the order's currency, for the order's amount made negative
 * (Integral's sign) proves the debit: DONE, with the event's own id. Its balance is not used — it
 * is from the broker's side. Everything else is NEEDS_REVIEW and says which: an event that is
 * there but different, none at all, or events that could not be read. In none of them is the
 * order resent.
 */
export function settlementFromLookup(
  lookup: EventLookup,
  order: {
    readonly currency: string;
    readonly amount: string;
    readonly externalTransactionId: string;
    /** Why the answer is missing, in words (the client's reason, or that the attempt never finished). */
    readonly unknownReason: string;
  },
): Settlement {
  const ext = order.externalTransactionId;
  const tail = 'Check Integral, then resolve it in the console; do not enter it again.';
  const head = `${order.unknownReason}; the customer may have been debited.`;
  switch (lookup.kind) {
    case 'FOUND': {
      const why = withdrawalDisagreement(lookup.event, order);
      if (why === null) {
        return {
          status: 'DONE',
          roorooTransactionId: lookup.event.transactionId,
          balanceAfter: null,
          availableAfter: null,
        };
      }
      return {
        status: 'NEEDS_REVIEW',
        reason: `${head} Integral has an event for externalTransactionId ${ext} (transactionId ${lookup.event.transactionId}) but it is not this debit: ${why}. ${tail}`,
      };
    }
    case 'ABSENT':
      return {
        status: 'NEEDS_REVIEW',
        reason: `${head} Integral's events from ${lookup.fromDate} were read and none carries externalTransactionId ${ext}. ${tail}`,
      };
    case 'UNAVAILABLE':
      return {
        status: 'NEEDS_REVIEW',
        reason: `${head} Integral's events could not be read to check (${lookup.reason}). ${tail}`,
      };
  }
}
