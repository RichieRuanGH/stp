import type { UnifiedDepositMessage } from './unified-deposit-message';

/**
 * What an adaptor made of one payload.
 *
 * These are three of the four outcomes in the adaptor spec §3. The fourth, "Discarded", is
 * decided before an adaptor is asked — the message was already stored — so it is not here.
 */
export type ConversionResult =
  | { readonly outcome: 'CONVERTED'; readonly message: UnifiedDepositMessage }
  /** A valid message that is not a completed deposit: a pending crypto transfer, a ping. */
  | { readonly outcome: 'IGNORED'; readonly reason: string }
  /** A required field is missing or invalid. Developer-facing text; never shown verbatim. */
  | { readonly outcome: 'PARSE_FAILED'; readonly errorMessage: string };

/**
 * What the intake service knows about a message that is not in its payload.
 *
 * Passed in rather than read by the adaptor, because `convert` is pure (rule 2 below): an
 * adaptor that called `new Date()` could not be tested without controlling the clock.
 */
export interface ConversionContext {
  /** When the message reached us. A deposit cannot have happened meaningfully after this. */
  readonly receivedAt: Date;
}

/**
 * One per channel: reads that channel's payload and reports what is in it.
 *
 * The contract every implementation must keep:
 *
 * 1. **`convert` never throws.** A payload is whatever arrived — the wrong shape, the wrong
 *    types, null. A throw becomes a 500 for an operator, and for a webhook it loses the
 *    message. Every failure is a `PARSE_FAILED` result, which is a record.
 * 2. **`convert` is pure.** No database, no clock, no network. It is given a payload and
 *    returns a decision, which is what makes a channel's rules testable without any of the
 *    rest of this system.
 * 3. **It does not build match keys.** `CLAUDE.md` and decisions.md both say the database
 *    builds them (`customer.fiat_match_key`, `customer.crypto_match_key`). An adaptor reports
 *    the sender's details; the database decides what they match.
 * 4. **It does not change values.** Only trimming, and upper-casing `network` because the
 *    spec says to. Currency, asset and amount are stored exactly as the channel gave them.
 *    The one exception is a channel that states an amount in its currency's smallest unit
 *    (Zai: `100` = $1.00): writing that as a decimal string is a change of format, not of
 *    value, and is done with string arithmetic (`adaptors/support/money.ts`).
 */
export interface ChannelAdaptor {
  /** Must match a `stp.channel.channel_code` row. */
  readonly channelCode: string;
  /**
   * The build that converted the message, written to `deposit_transaction.adaptor_version`.
   * Bumped whenever the mapping changes, so a later fix can be matched to affected rows.
   */
  readonly adaptorVersion: string;
  convert(payload: unknown, context: ConversionContext): ConversionResult;
}

/** Injection token: adaptors are registered by channel, so the set can grow without edits. */
export const CHANNEL_ADAPTORS = 'CHANNEL_ADAPTORS';
