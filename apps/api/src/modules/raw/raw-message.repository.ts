import type { AdaptorResult } from '@stp/shared';
import { sql } from 'kysely';
import type { Queryable, Tx } from '../../common/db/db';
import type { AdaptorErrorInput, RawMessage, RawPayload, StoreRawMessageInput } from './raw.types';

/**
 * The only SQL in the codebase that touches `raw.*`.
 *
 * The guide, section 4: "A module exposes a service; other modules call the service, never its
 * repository or tables." Keeping every statement here is what makes that enforceable — and
 * what makes the module reusable by the webhook adaptors, which will need exactly these
 * operations and no others.
 *
 * Columns are `snake_case` in the database and mapped to `camelCase` at this boundary, so no
 * caller above this file sees database spelling.
 */

/** Columns that make up a `RawMessage`: deliberately not `payload` or `payload_text`. */
const MESSAGE_COLUMNS = [
  'raw_message_id',
  'channel_code',
  'source_address',
  'event_id',
  'adaptor_result',
  'received_at',
  'processed_at',
  'entered_by',
] as const;

interface MessageRow {
  raw_message_id: string | number | bigint;
  channel_code: string;
  source_address: string;
  event_id: string;
  adaptor_result: string;
  received_at: Date;
  processed_at: Date | null;
  entered_by: string | null;
}

function toMessage(row: MessageRow): RawMessage {
  return {
    rawMessageId: String(row.raw_message_id),
    channelCode: row.channel_code,
    sourceAddress: row.source_address,
    eventId: row.event_id,
    adaptorResult: row.adaptor_result as AdaptorResult,
    receivedAt: row.received_at,
    processedAt: row.processed_at,
    enteredBy: row.entered_by,
  };
}

/**
 * Inserts the message, or returns null when `(source_address, event_id)` is already stored.
 *
 * `ON CONFLICT DO NOTHING` rather than a SELECT followed by an INSERT: two pushes of the same
 * event can arrive at once, and the check-then-act version stores both. It also means a
 * duplicate fires no row trigger, so a discarded message needs no audit event.
 */
export async function insertRawMessage(
  tx: Tx,
  input: StoreRawMessageInput,
): Promise<RawMessage | null> {
  const row = await tx
    .insertInto('raw.raw_message')
    .values({
      channel_code: input.channelCode,
      source_address: input.sourceAddress,
      event_id: input.eventId,
      payload_text: input.payloadText,
      payload: JSON.stringify(input.payload),
      entered_by: input.enteredBy ?? null,
      // Left to the column default (now(), the transaction start time) when the caller does
      // not know better.
      ...(input.receivedAt ? { received_at: input.receivedAt } : {}),
    })
    .onConflict((oc) => oc.columns(['source_address', 'event_id']).doNothing())
    .returning(MESSAGE_COLUMNS)
    .executeTakeFirst();
  return row ? toMessage(row as MessageRow) : null;
}

export async function findRawMessageById(q: Queryable, id: string): Promise<RawMessage | null> {
  const row = await q
    .selectFrom('raw.raw_message')
    .select(MESSAGE_COLUMNS)
    .where('raw_message_id', '=', id)
    .executeTakeFirst();
  return row ? toMessage(row as MessageRow) : null;
}

export async function findRawMessageBySourceEvent(
  q: Queryable,
  sourceAddress: string,
  eventId: string,
): Promise<RawMessage | null> {
  const row = await q
    .selectFrom('raw.raw_message')
    .select(MESSAGE_COLUMNS)
    .where('source_address', '=', sourceAddress)
    .where('event_id', '=', eventId)
    .executeTakeFirst();
  return row ? toMessage(row as MessageRow) : null;
}

export async function findRawPayload(q: Queryable, id: string): Promise<RawPayload | null> {
  const row = await q
    .selectFrom('raw.raw_message')
    .select(['raw_message_id', 'payload_text', 'payload'])
    .where('raw_message_id', '=', id)
    .executeTakeFirst();
  if (!row) return null;
  return {
    rawMessageId: String(row.raw_message_id),
    payloadText: row.payload_text,
    payload: row.payload,
  };
}

/**
 * Whether a channel and one of its sender addresses are switched on, or null when the address
 * is not registered for that channel.
 *
 * Not locked: a message landing in the same instant a channel is switched off counts as having
 * arrived before it. The switch-off applies from its commit onward, which is what it promises.
 */
export async function findSourceStatus(
  q: Queryable,
  channelCode: string,
  sourceAddress: string,
): Promise<{ readonly channelStatus: string; readonly sourceStatus: string } | null> {
  const row = await q
    .selectFrom('stp.channel_source as s')
    .innerJoin('stp.channel as c', 'c.channel_code', 's.channel_code')
    .select(['c.status as channel_status', 's.status as source_status'])
    .where('s.channel_code', '=', channelCode)
    .where('s.source_address', '=', sourceAddress)
    .executeTakeFirst();
  return row ? { channelStatus: row.channel_status, sourceStatus: row.source_status } : null;
}

/**
 * Whether the stored payload is the same as `payload`.
 *
 * Compared as jsonb, which ignores key order and whitespace: the same entry built in another
 * order is the same entry. Serialised exactly as `insertRawMessage` stores it, so the two sides
 * of the comparison cannot drift apart.
 */
export async function rawPayloadEquals(
  q: Queryable,
  id: string,
  payload: unknown,
): Promise<boolean> {
  const row = await q
    .selectFrom('raw.raw_message')
    .select(sql<boolean>`payload = ${JSON.stringify(payload)}::jsonb`.as('same'))
    .where('raw_message_id', '=', id)
    .executeTakeFirst();
  return row?.same === true;
}

/**
 * Moves a message out of RECEIVED, and stamps `processed_at` because
 * `ck_raw_message_processed` ties the two: `(adaptor_result = 'RECEIVED') = (processed_at IS
 * NULL)`.
 *
 * The `where` clause includes `adaptor_result = 'RECEIVED'`, so a message that was already
 * processed updates no rows and the caller can tell the difference between "not found" and
 * "already done" — which matters, because converting a message twice would mean two deposits
 * from one push.
 */
export async function setAdaptorResult(
  tx: Tx,
  id: string,
  result: Exclude<AdaptorResult, 'RECEIVED'>,
): Promise<RawMessage | null> {
  const row = await tx
    .updateTable('raw.raw_message')
    .set({ adaptor_result: result, processed_at: new Date() })
    .where('raw_message_id', '=', id)
    .where('adaptor_result', '=', 'RECEIVED')
    .returning(MESSAGE_COLUMNS)
    .executeTakeFirst();
  return row ? toMessage(row as MessageRow) : null;
}

/**
 * Records why the adaptor could not convert a message.
 *
 * `ux_adaptor_error_open` allows one OPEN error per message, so a second attempt on the same
 * message raises a unique violation rather than piling up rows.
 */
export async function insertAdaptorError(
  tx: Tx,
  rawMessageId: string,
  input: AdaptorErrorInput,
): Promise<string> {
  const row = await tx
    .insertInto('raw.adaptor_error')
    .values({
      raw_message_id: rawMessageId,
      adaptor_version: input.adaptorVersion,
      error_message: input.errorMessage,
    })
    .returning('error_id')
    .executeTakeFirstOrThrow();
  return String(row.error_id);
}

/**
 * Where a stored message ended up: its transaction, or the reason there is not one.
 *
 * Richie, 2026-10-08: stored original data must never be a dead end. `trg_raw_converted_has_deposit`
 * (migration 20261008000002) makes the inconsistent state impossible to write; this makes the
 * state readable, which is what somebody investigating a deposit actually needs.
 */
export interface MessageTrace {
  readonly rawMessageId: string;
  readonly channelCode: string;
  readonly eventId: string;
  readonly receivedAt: Date;
  readonly adaptorResult: AdaptorResult;
  /** The transaction this message became, or null. */
  readonly txnId: string | null;
  /** The transaction's current status, for the common case of looking one up. */
  readonly depositStatus: string | null;
  /** The unresolved adaptor error, when the message could not be parsed. */
  readonly openError: string | null;
  /**
   * False only while a message sits in RECEIVED: stored, with no transaction and no reason
   * yet. Every other state explains itself — CONVERTED has its transaction, PARSE_FAILED has
   * its error, IGNORED was deliberately not a deposit.
   */
  readonly accountedFor: boolean;
}

export async function traceRawMessage(q: Queryable, id: string): Promise<MessageTrace | null> {
  const row = await q
    .selectFrom('raw.raw_message as m')
    .leftJoin('stp.deposit_transaction as d', 'd.raw_message_id', 'm.raw_message_id')
    .leftJoin('raw.adaptor_error as e', (join) =>
      join.onRef('e.raw_message_id', '=', 'm.raw_message_id').on('e.resolution', '=', 'OPEN'),
    )
    .select([
      'm.raw_message_id',
      'm.channel_code',
      'm.event_id',
      'm.received_at',
      'm.adaptor_result',
      'd.txn_id',
      'd.status as deposit_status',
      'e.error_message',
    ])
    .where('m.raw_message_id', '=', id)
    .executeTakeFirst();

  if (!row) return null;
  const adaptorResult = row.adaptor_result as AdaptorResult;
  return {
    rawMessageId: String(row.raw_message_id),
    channelCode: row.channel_code,
    eventId: row.event_id,
    receivedAt: row.received_at,
    adaptorResult,
    txnId: row.txn_id ?? null,
    depositStatus: row.deposit_status ?? null,
    openError: row.error_message ?? null,
    accountedFor: adaptorResult !== 'RECEIVED',
  };
}

/**
 * How many stored messages have no transaction and no explanation.
 *
 * Only RECEIVED can be in that state, so this is a health number rather than a search: it
 * should be zero at rest, and anything else means messages were stored and never processed.
 * `ix_raw_message_pending` indexes exactly this predicate.
 */
export async function countUnaccountedMessages(q: Queryable, since?: Date): Promise<number> {
  let query = q
    .selectFrom('raw.raw_message')
    .select((eb) => eb.fn.countAll<string>().as('n'))
    .where('adaptor_result', '=', 'RECEIVED');
  if (since) query = query.where('received_at', '>=', since);
  const row = await query.executeTakeFirstOrThrow();
  return Number(row.n);
}
