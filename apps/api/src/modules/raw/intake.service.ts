import { Inject, Injectable } from '@nestjs/common';
import { MANUAL_CHANNEL } from '@stp/shared';
import { sql } from 'kysely';
import { uuidv7 } from 'uuidv7';
import type { AuditActor } from '../../common/audit/audit.service';
import { AuditService } from '../../common/audit/audit.service';
import type { Tx } from '../../common/db/db';
import { ApiError, mapDbError } from '../../common/db/pg-errors';
import { CHANNEL_ADAPTORS, type ChannelAdaptor } from './channel-adaptor';
import { writeDeposit } from './deposit-writer.repository';
import { RawMessageService } from './raw-message.service';
import { recordedRejection } from './rejection-message';

/** What a caller hands in. One shape for a webhook push and for a console entry. */
export interface ReceiveInput {
  readonly channelCode: string;
  readonly sourceAddress: string;
  /**
   * The provider's unique event id. Required for a channel, because it is the dedupe key.
   * Omitted for MANUAL, where there is no provider event and the raw layer generates one.
   */
  readonly eventId?: string | undefined;
  /** The moment the message arrived. See `StoreRawMessageInput.receivedAt`. */
  readonly receivedAt?: Date | undefined;
  readonly payloadText: string;
  readonly payload: unknown;
  readonly enteredBy?: string | null;
}

/**
 * The outcome of taking one message in.
 *
 * Every variant carries `rawMessageId`, because in every one of them the message was stored —
 * that is the raw layer's first job. The two cases where nothing is stored are errors, not
 * outcomes: a duplicate transaction id and a repeated transaction hash both throw, because
 * `CLAUDE.md` requires that they store nothing.
 */
export type IntakeResult =
  | { readonly outcome: 'CONVERTED'; readonly rawMessageId: string; readonly txnId: string }
  | { readonly outcome: 'DUPLICATE'; readonly rawMessageId: string }
  | { readonly outcome: 'IGNORED'; readonly rawMessageId: string; readonly reason: string }
  | {
      readonly outcome: 'PARSE_FAILED';
      readonly rawMessageId: string;
      readonly errorMessage: string;
    };

/** The savepoint the deposit write is undone to when conversion is rejected. */
const SAVEPOINT = 'sp_convert';

/**
 * The raw layer's entry point: original → unified → central transaction table.
 *
 * Both sources of deposits come through here. A webhook adaptor and the console differ only in
 * which `ChannelAdaptor` reads the payload; everything after that is the same, which is the
 * point — `stp.deposit_transaction` is the handoff to the match engine, and it should not
 * matter to the match engine how a deposit arrived.
 *
 * This service only ever INSERTs a deposit with status NEW. It never updates a status: that
 * belongs to `StatusService`, so the producer/consumer boundary at the transaction table stays
 * one-way.
 */
@Injectable()
export class IntakeService {
  private readonly adaptors: ReadonlyMap<string, ChannelAdaptor>;

  constructor(
    private readonly rawMessages: RawMessageService,
    private readonly audit: AuditService,
    @Inject(CHANNEL_ADAPTORS) adaptors: readonly ChannelAdaptor[],
  ) {
    this.adaptors = new Map(adaptors.map((a) => [a.channelCode, a]));
  }

  /**
   * Would this message be understood? Runs the channel's adaptor on it and stores nothing. For a
   * caller that is going to ask for a person's approval before storing: the approver should not
   * be handed an entry that can only fail.
   */
  check(
    channelCode: string,
    payload: unknown,
    receivedAt: Date,
  ): { readonly ok: true } | { readonly ok: false; readonly message: string } {
    const adaptor = this.adaptors.get(channelCode);
    if (!adaptor) return { ok: false, message: `no adaptor for channel ${channelCode}` };
    const conversion = adaptor.convert(payload, { receivedAt });
    if (conversion.outcome === 'PARSE_FAILED')
      return { ok: false, message: conversion.errorMessage };
    return { ok: true };
  }

  async receive(tx: Tx, input: ReceiveInput, actor: AuditActor): Promise<IntakeResult> {
    const eventId = this.eventIdFor(input);

    const stored = await this.rawMessages.store(
      tx,
      {
        channelCode: input.channelCode,
        sourceAddress: input.sourceAddress,
        eventId,
        payloadText: input.payloadText,
        payload: input.payload,
        ...(input.receivedAt ? { receivedAt: input.receivedAt } : {}),
        enteredBy: input.enteredBy ?? null,
      },
      actor,
    );

    const rawMessageId = stored.message.rawMessageId;
    if (stored.outcome === 'DUPLICATE') {
      // The adaptor spec's "Discarded": already stored, so not converted again. Returning
      // rather than throwing is what lets a webhook handler acknowledge a provider's retry.
      return { outcome: 'DUPLICATE', rawMessageId };
    }

    const adaptor = this.adaptors.get(input.channelCode);
    if (!adaptor) {
      /**
       * A channel registered in `stp.channel` with no adaptor in code. Throwing here would
       * roll back the store and lose the provider's message along with the evidence that it
       * arrived. Recording it keeps both, and the error is visible in `raw.adaptor_error`.
       */
      return this.recordFailure(
        tx,
        rawMessageId,
        'unknown',
        `no adaptor for channel ${input.channelCode}`,
      );
    }

    // The stored row's own `received_at`, so the adaptor judges against the time on record.
    const conversion = adaptor.convert(input.payload, { receivedAt: stored.message.receivedAt });

    if (conversion.outcome === 'IGNORED') {
      await this.rawMessages.markIgnored(tx, rawMessageId);
      return { outcome: 'IGNORED', rawMessageId, reason: conversion.reason };
    }

    if (conversion.outcome === 'PARSE_FAILED') {
      return this.recordFailure(tx, rawMessageId, adaptor.adaptorVersion, conversion.errorMessage);
    }

    /**
     * The deposit write runs inside a savepoint.
     *
     * Two kinds of failure can come out of it and they need opposite handling. A value the
     * database rejects — a wrong IBAN check digit, an unknown account field — is a failed
     * conversion, and Richie's decision is to keep the record of the attempt: undo the deposit
     * write, mark the message PARSE_FAILED, commit. A duplicate transaction id is the other
     * kind: `CLAUDE.md` says it stores nothing, so it propagates and takes the whole
     * transaction with it, including the raw message.
     *
     * Without the savepoint there is no choice to make — in PostgreSQL the first failed
     * statement aborts the transaction, so every failure would behave like the second kind and
     * the record of a mistyped IBAN would be lost.
     */
    await sql.raw(`savepoint ${SAVEPOINT}`).execute(tx);
    try {
      const txnId = await writeDeposit(tx, {
        rawMessageId,
        channelCode: input.channelCode,
        adaptorVersion: adaptor.adaptorVersion,
        actorUserId: this.actorForHistory(input, actor),
        message: conversion.message,
      });

      await this.rawMessages.markConverted(tx, rawMessageId);

      /**
       * The second audit event (Richie, 2026-10-08). The first one, on `raw.raw_message`, is
       * written by `store` because a deferred trigger demands it. This one points at the
       * deposit, which is what makes a search by `txn_id` find the operation at all —
       * `ix_event_object` indexes (object_table, object_id), and the first event's object_id
       * is a raw message id.
       */
      await this.audit.record(tx, {
        actor,
        eventType: 'RECORD_CREATED',
        objectTable: 'stp.deposit_transaction',
        objectId: txnId,
        after: {
          txn_id: txnId,
          raw_message_id: rawMessageId,
          channel_code: input.channelCode,
          rail: conversion.message.rail,
          provider_txn_id: conversion.message.providerTxnId,
          currency: conversion.message.currency,
          amount: conversion.message.amount,
          status: 'NEW',
          // Masked by AuditService on the way in.
          sender_institution_code: conversion.message.senderInstitutionCode,
          sender_account_number: conversion.message.senderAccountNumber,
          sender_address: conversion.message.senderAddress,
        },
      });

      await sql.raw(`release savepoint ${SAVEPOINT}`).execute(tx);
      return { outcome: 'CONVERTED', rawMessageId, txnId };
    } catch (e) {
      const mapped = mapDbError(e);
      if (!isConversionRejection(mapped)) {
        // A conflict, or something unexpected. Let it roll the transaction back: nothing is
        // stored, which is what a duplicate must do.
        throw mapped ?? e;
      }
      await sql.raw(`rollback to savepoint ${SAVEPOINT}`).execute(tx);
      return this.recordFailure(tx, rawMessageId, adaptor.adaptorVersion, recordedRejection(e));
    }
  }

  /** Marks the message PARSE_FAILED and records why, which the deferred trigger requires. */
  private async recordFailure(
    tx: Tx,
    rawMessageId: string,
    adaptorVersion: string,
    errorMessage: string,
  ): Promise<IntakeResult> {
    await this.rawMessages.markParseFailed(tx, rawMessageId, { adaptorVersion, errorMessage });
    return { outcome: 'PARSE_FAILED', rawMessageId, errorMessage };
  }

  /**
   * MANUAL has no provider event, so the raw layer generates the id. Every other channel must
   * supply one: it is the dedupe key, and without it a provider's retry would be stored and
   * converted a second time.
   */
  private eventIdFor(input: ReceiveInput): string {
    if (input.eventId) return input.eventId;
    if (input.channelCode === MANUAL_CHANNEL) return uuidv7();
    throw new ApiError(
      422,
      'EVENT_ID_REQUIRED',
      'A message from a channel must carry the provider event id.',
    );
  }

  /**
   * `stp.status_history.changed_by` is NOT NULL and references a user. A manual entry's first
   * history row belongs to the operator who entered it; automatic intake belongs to the actor
   * the caller is acting as, which for a webhook is the SYSTEM user.
   */
  private actorForHistory(input: ReceiveInput, actor: AuditActor): string {
    const userId = input.enteredBy ?? actor.userId;
    if (!userId) {
      throw new ApiError(
        500,
        'NO_ACTOR_FOR_HISTORY',
        'A deposit cannot be recorded without an acting user.',
      );
    }
    return userId;
  }
}

/**
 * Whether a database error means "this payload produced a row the database refuses", as
 * opposed to a conflict with something already stored.
 *
 * Only `BUSINESS_RULE_REFUSED` qualifies: it covers check-constraint violations and trigger
 * raises, which is how `customer.normalise_account_fields` reports a bad field. A conflict
 * (409) must not be turned into a PARSE_FAILED record, because the deposit it conflicts with
 * is already the complete record of that transaction.
 */
function isConversionRejection(mapped: ApiError | null): boolean {
  return mapped?.code === 'BUSINESS_RULE_REFUSED';
}
