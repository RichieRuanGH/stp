import { Injectable } from '@nestjs/common';
import { MANUAL_CHANNEL } from '@stp/shared';
import type { AuditActor } from '../../common/audit/audit.service';
import { AuditService } from '../../common/audit/audit.service';
import type { Queryable, Tx } from '../../common/db/db';
import { ApiError, mapDbError } from '../../common/db/pg-errors';
import {
  countUnaccountedMessages,
  findRawMessageById,
  findRawMessageBySourceEvent,
  findRawPayload,
  findSourceStatus,
  insertAdaptorError,
  insertRawMessage,
  rawPayloadEquals,
  setAdaptorResult,
  traceRawMessage,
  type MessageTrace,
} from './raw-message.repository';
import type {
  AdaptorErrorInput,
  RawMessage,
  RawPayload,
  StoreRawMessageInput,
  StoreResult,
} from './raw.types';

/** The audit object_table for everything in this module. Matches the column's own pattern. */
const OBJECT_TABLE = 'raw.raw_message';

/**
 * The intake layer: the record of what arrived, stored once and never altered.
 *
 * This is the only code allowed to write `raw.*`. Manual entry calls it inside its own
 * transaction, and the webhook adaptors (BCB, CApay, Fireblocks) will call the same methods
 * with a different channel code — which is the whole reason it is a module of its own rather
 * than part of the deposits service.
 *
 * Every method takes a transaction rather than opening one. A raw message is never the whole
 * unit of work: manual entry writes the message, the deposit, its sender keys, the status
 * history and the audit event together, and the database checks at COMMIT that they are all
 * there.
 */
@Injectable()
export class RawMessageService {
  constructor(private readonly audit: AuditService) {}

  /**
   * Stores an inbound message, or reports that it is already stored.
   *
   * The audit event is written here rather than left to the caller, because the database does
   * not leave it optional: `trg_audit_manual_raw` refuses the transaction at COMMIT unless a
   * `DEPOSIT_MANUAL_ENTERED` event names this exact row in the same transaction id. There is
   * no choice of event type to delegate — MANUAL must use that one — so taking the decision
   * away from callers removes a way to be wrong rather than a useful option.
   */
  async store(tx: Tx, input: StoreRawMessageInput, actor: AuditActor): Promise<StoreResult> {
    assertEntererMatchesChannel(input);
    await this.assertAccepting(tx, input);
    const message = await this.guard(() => insertRawMessage(tx, input));

    if (!message) {
      // `(source_address, event_id)` is already stored. The adaptor spec calls this outcome
      // "Discarded: Nothing stored", so there is nothing to audit — nothing changed.
      const existing = await findRawMessageBySourceEvent(tx, input.sourceAddress, input.eventId);
      if (!existing) {
        // The insert conflicted, so a row exists with this key. Not finding it means the
        // conflict was on some other unique constraint, and silently returning DUPLICATE would
        // tell the caller their message is safely stored when it is not.
        throw new ApiError(
          500,
          'RAW_MESSAGE_CONFLICT_UNRESOLVED',
          'The message could not be stored and no existing message matches it.',
        );
      }
      return { outcome: 'DUPLICATE', message: existing };
    }

    await this.guard(() =>
      this.audit.record(tx, {
        actor,
        /**
         * MANUAL is a human action on a human-only event type; a webhook push is a system
         * event. Using the manual type for a webhook would make the audit trail claim an
         * operator typed a deposit nobody typed — and `audit.check_actor` would refuse it
         * anyway, since DEPOSIT_MANUAL_ENTERED is `human_only`.
         */
        eventType:
          input.channelCode === MANUAL_CHANNEL ? 'DEPOSIT_MANUAL_ENTERED' : 'WEBHOOK_RECEIVED',
        objectTable: OBJECT_TABLE,
        objectId: message.rawMessageId,
        /**
         * Metadata only. The guide, section 10: "full bodies stay in raw/stp". The payload is
         * in the row this event points at, and `mask` would hide it here in any case.
         */
        after: {
          channel_code: message.channelCode,
          source_address: message.sourceAddress,
          event_id: message.eventId,
          adaptor_result: message.adaptorResult,
        },
      }),
    );

    return { outcome: 'STORED', message };
  }

  /** The adaptor produced a unified message and a deposit row from this message. */
  async markConverted(tx: Tx, rawMessageId: string): Promise<RawMessage> {
    return this.mark(tx, rawMessageId, 'CONVERTED');
  }

  /**
   * A valid message that is not a completed deposit — a crypto transfer still pending, a
   * status ping. Kept, not converted.
   */
  async markIgnored(tx: Tx, rawMessageId: string): Promise<RawMessage> {
    return this.mark(tx, rawMessageId, 'IGNORED');
  }

  /**
   * The adaptor could not extract the required fields: marks the message and records the
   * error in one call.
   *
   * These are not separable. `raw.check_parse_failed_listed` is deferred and refuses, at
   * COMMIT, any message that is PARSE_FAILED with no `raw.adaptor_error` row. Two methods
   * would let a caller write a state the database rejects, and the failure would surface at
   * the end of the transaction with no clue which message caused it.
   */
  async markParseFailed(
    tx: Tx,
    rawMessageId: string,
    error: AdaptorErrorInput,
  ): Promise<RawMessage> {
    const message = await this.mark(tx, rawMessageId, 'PARSE_FAILED');
    await this.guard(() => insertAdaptorError(tx, rawMessageId, error));
    return message;
  }

  /**
   * Where a stored message ended up: its transaction, or the reason there is not one.
   *
   * The counterpart to the database rule that a CONVERTED message must have a deposit. The
   * rule makes "stored but untraceable" impossible to write; this makes the answer readable
   * for whoever is holding a message id and asking where the money went.
   */
  async trace(q: Queryable, rawMessageId: string): Promise<MessageTrace | null> {
    return traceRawMessage(q, rawMessageId);
  }

  /**
   * How many stored messages have no transaction and no explanation. Zero at rest; anything
   * else means messages arrived and were never processed.
   */
  async countUnaccounted(q: Queryable, since?: Date): Promise<number> {
    return countUnaccountedMessages(q, since);
  }

  /**
   * Whether a repeated request carries the same contents as the stored original.
   *
   * Not a sensitive view, unlike `revealPayload`: nothing leaves the database but a yes or no,
   * so there is nothing for an audit event to record.
   */
  async payloadMatches(q: Queryable, rawMessageId: string, payload: unknown): Promise<boolean> {
    return rawPayloadEquals(q, rawMessageId, payload);
  }

  /** The message without its payload. Reading the payload is `revealPayload`. */
  async findById(q: Queryable, rawMessageId: string): Promise<RawMessage | null> {
    return findRawMessageById(q, rawMessageId);
  }

  /**
   * Returns the stored payload and records that someone read it.
   *
   * `CLAUDE.md` lists the raw message reveal as a logged sensitive view. The payload holds
   * whatever account numbers and addresses the channel sent, so the useful question later is
   * not whether it can be read but who read it: `SENSITIVE_VIEWED` is a DATA_VIEW event, and
   * `ck_event_session` requires the actor's session, which is why `actor.sessionId` must be
   * set.
   *
   * The event is written only after the message is found, so a probe for an id that does not
   * exist leaves no misleading "viewed" entry.
   */
  async revealPayload(tx: Tx, rawMessageId: string, actor: AuditActor): Promise<RawPayload> {
    const payload = await findRawPayload(tx, rawMessageId);
    if (!payload) throw notFound(rawMessageId);

    await this.guard(() =>
      this.audit.record(tx, {
        actor,
        eventType: 'SENSITIVE_VIEWED',
        objectTable: OBJECT_TABLE,
        objectId: rawMessageId,
        detail: { what: 'raw payload' },
      }),
    );

    return payload;
  }

  /**
   * Moves a message out of RECEIVED, telling the two failure cases apart.
   *
   * The UPDATE matches on `adaptor_result = 'RECEIVED'`, so no rows changed means either the
   * message is gone or it was already processed. Collapsing both into one answer would let a
   * replayed push look like a successful conversion, and one deposit would become two.
   */
  private async mark(
    tx: Tx,
    rawMessageId: string,
    result: 'CONVERTED' | 'IGNORED' | 'PARSE_FAILED',
  ): Promise<RawMessage> {
    const updated = await this.guard(() => setAdaptorResult(tx, rawMessageId, result));
    if (updated) return updated;

    const existing = await findRawMessageById(tx, rawMessageId);
    if (!existing) throw notFound(rawMessageId);
    throw new ApiError(
      409,
      'RAW_MESSAGE_ALREADY_PROCESSED',
      `This message was already processed as ${existing.adaptorResult}.`,
    );
  }

  /**
   * Refuses a message from a channel or a sender address that is switched off.
   *
   * `stp.dict_channel_status`: DISABLED means "pushes are rejected; no new data". Nothing enforced
   * that rule before, so switching off a channel, or a sender address that had been
   * compromised, changed nothing. Refused here, before the insert, so nothing is stored.
   *
   * An address not registered at all is left to `fk_raw_message_source`, which refuses it on
   * insert with its own answer.
   */
  private async assertAccepting(tx: Tx, input: StoreRawMessageInput): Promise<void> {
    const status = await findSourceStatus(tx, input.channelCode, input.sourceAddress);
    if (!status) return;
    if (status.channelStatus !== 'ACTIVE') {
      throw new ApiError(
        403,
        'CHANNEL_DISABLED',
        `Channel ${input.channelCode} is switched off and accepts no new data.`,
      );
    }
    if (status.sourceStatus !== 'ACTIVE') {
      throw new ApiError(
        403,
        'SOURCE_DISABLED',
        `This sender address is switched off for channel ${input.channelCode}.`,
      );
    }
  }

  /**
   * Runs a database call and turns PostgreSQL errors into the API's error shape.
   *
   * Most of this module's rules are constraints and triggers, so a refused write is the schema
   * answering, not a fault. An unrecognised error is rethrown untouched: a bug in this file
   * must not be reported to an operator as a business rule they can fix.
   */
  private async guard<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (e) {
      const mapped = mapDbError(e);
      throw mapped ?? e;
    }
  }
}

/**
 * Checks `enteredBy` against the channel before the database does.
 *
 * `ck_raw_entered_by` already enforces this — `(channel_code = 'MANUAL') = (entered_by IS NOT
 * NULL)` — but the error it produces is misleading. On MANUAL the BEFORE trigger
 * `raw.check_manual_entry` runs first, and `iam.has_permission(NULL, ...)` is false, so a
 * field the API forgot to send comes back as "you may not enter manual deposits". An operator
 * reading that goes to an admin to ask for a permission they already hold, and the actual bug
 * stays hidden.
 *
 * Checking here costs two comparisons and makes the answer name the real problem.
 */
function assertEntererMatchesChannel(input: StoreRawMessageInput): void {
  const isManual = input.channelCode === MANUAL_CHANNEL;
  const hasEnterer = Boolean(input.enteredBy);

  if (isManual && !hasEnterer) {
    throw new ApiError(
      422,
      'MANUAL_ENTRY_NEEDS_OPERATOR',
      'A manual entry must record which operator entered it.',
    );
  }
  if (!isManual && hasEnterer) {
    throw new ApiError(
      422,
      'WEBHOOK_CANNOT_NAME_OPERATOR',
      'A message received from a channel cannot be attributed to an operator.',
    );
  }
}

function notFound(rawMessageId: string): ApiError {
  return new ApiError(404, 'RAW_MESSAGE_NOT_FOUND', `No stored message with id ${rawMessageId}.`);
}
