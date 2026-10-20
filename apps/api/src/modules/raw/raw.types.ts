import type { AdaptorResult } from '@stp/shared';

/** What a caller hands in to store an inbound message. */
export interface StoreRawMessageInput {
  /** `stp.channel.channel_code`. MANUAL for console entry; a provider code for a webhook. */
  readonly channelCode: string;
  /**
   * Who sent the push. Must be registered in `stp.channel_source` for this channel
   * (`fk_raw_message_source`): an unregistered sender is how a forged webhook arrives.
   */
  readonly sourceAddress: string;
  /**
   * The provider's unique event ID, and with `sourceAddress` the dedupe key
   * (`uq_raw_message_source_event`). Manual entry has no provider event, so the caller
   * generates a UUID — a typed transaction ID is deduplicated on the deposit instead, by
   * `ux_txn_manual_txn_id_ci`.
   */
  readonly eventId: string;
  /**
   * The message exactly as received, unparsed. Stored byte for byte: this is the evidence
   * shown to a provider in a dispute, so it is never re-serialised from `payload`.
   */
  readonly payloadText: string;
  /** The same message parsed, for querying. Stored as jsonb. */
  readonly payload: unknown;
  /**
   * When the message actually arrived.
   *
   * Optional, defaulting to the column's `now()`. It exists because `now()` in PostgreSQL is
   * the TRANSACTION start time: a webhook handler that verifies a signature and reads the
   * database before storing would record a time earlier than the arrival, and several messages
   * stored in one transaction would all share it. A handler that takes the timestamp the moment
   * the request lands passes it here.
   */
  readonly receivedAt?: Date | undefined;
  /**
   * The operator, for MANUAL only. `ck_raw_entered_by` requires it there and forbids it
   * everywhere else; `ck_raw_entered_by_human` additionally refuses the SYSTEM user; and
   * `raw.check_manual_entry` requires the user to hold `DEPOSIT_MANUAL_ENTRY`.
   */
  readonly enteredBy?: string | null;
}

/**
 * A stored message, without its payload.
 *
 * The payload is the sensitive part — it holds whatever account numbers the channel sent — so
 * it is absent here by design and read through `revealPayload`, which logs the view. A caller
 * cannot pass account details around by accident when the usual object does not carry them.
 */
export interface RawMessage {
  /** `bigint`, carried as a string: the values outgrow a JavaScript number. */
  readonly rawMessageId: string;
  readonly channelCode: string;
  readonly sourceAddress: string;
  readonly eventId: string;
  readonly adaptorResult: AdaptorResult;
  readonly receivedAt: Date;
  readonly processedAt: Date | null;
  readonly enteredBy: string | null;
}

/**
 * The outcome of storing a message.
 *
 * `DUPLICATE` is a normal result, not an error. The adaptor spec's table calls it "Discarded:
 * Nothing stored" — a provider replaying a webhook is expected behaviour, and a caller that
 * acknowledges it is behaving correctly. Making it an exception would have every webhook
 * handler catch an error on its happy path.
 */
export type StoreResult =
  | { readonly outcome: 'STORED'; readonly message: RawMessage }
  | { readonly outcome: 'DUPLICATE'; readonly message: RawMessage };

/** What the adaptor could not do, recorded against the message it failed on. */
export interface AdaptorErrorInput {
  /** The adaptor build that failed, so a fix can be matched to the messages it affects. */
  readonly adaptorVersion: string;
  /** Developer-facing. Never shown to an operator verbatim — it can quote payload values. */
  readonly errorMessage: string;
}

/** The payload, returned only by the audited reveal. */
export interface RawPayload {
  readonly rawMessageId: string;
  readonly payloadText: string;
  readonly payload: unknown;
}
