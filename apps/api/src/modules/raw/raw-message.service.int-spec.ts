import { CONSOLE_SOURCE, MANUAL_CHANNEL } from '@stp/shared';
import {
  closeTestDatabase,
  DEV_ADMIN_ID,
  DEV_OPERATOR_ID,
  openTestSession,
  registerTestChannel,
  requireDevSeed,
  testDatabase,
  uniqueId,
} from '../../../test/db-harness';
import { AuditService } from '../../common/audit/audit.service';
import { SYSTEM_USER_ID } from '../../common/db/db';
import { ApiError } from '../../common/db/pg-errors';
import { withTx } from '../../common/db/with-tx';
import { writeDeposit } from './deposit-writer.repository';
import { RawMessageService } from './raw-message.service';

const db = testDatabase();
const raw = new RawMessageService(new AuditService());

/** A webhook channel, so the rules that differ from MANUAL are reachable. */
let webhook: { channelCode: string; sourceAddress: string };

beforeAll(async () => {
  await requireDevSeed();
  webhook = await registerTestChannel('TESTWH');
});
afterAll(closeTestDatabase);

const manualInput = (eventId: string) => ({
  channelCode: MANUAL_CHANNEL,
  sourceAddress: CONSOLE_SOURCE,
  eventId,
  payloadText: '{"transactionId":"TX-1","amount":"250.50"}',
  payload: { transactionId: 'TX-1', amount: '250.50' },
  enteredBy: DEV_OPERATOR_ID,
});

const operator = (requestId: string) => ({ userId: DEV_OPERATOR_ID, requestId });

/** The smallest deposit the columns accept, so a CONVERTED message has something behind it. */
const writeMinimalDeposit = (tx: Parameters<typeof writeDeposit>[0], rawMessageId: string) =>
  writeDeposit(tx, {
    rawMessageId,
    channelCode: MANUAL_CHANNEL,
    adaptorVersion: 'manual-1',
    actorUserId: DEV_OPERATOR_ID,
    message: {
      rail: 'FIAT',
      providerTxnId: uniqueId('minimal'),
      currency: 'AUD',
      amount: '1.00',
      feeAmount: null,
      providerStatus: 'COMPLETED',
      occurredAt: new Date('2026-10-08T00:00:00.000Z'),
      senderAccountName: null,
      senderInstitutionCode: null,
      senderAccountNumber: null,
      reference: null,
      receivingAccount: null,
      senderAddress: null,
      network: null,
      txHash: null,
      memoTag: null,
      receivingAddress: null,
      note: null,
    },
  });

const auditEventsFor = (requestId: string) =>
  db
    .selectFrom('audit.event_log')
    .select(['event_type', 'object_table', 'object_id', 'after_data', 'category'])
    .where('request_id', '=', requestId)
    .orderBy('event_id')
    .execute();

describe('RawMessageService.store', () => {
  it('stores a manual message and audits it, so the transaction commits', async () => {
    // `trg_audit_manual_raw` is deferred: without a DEPOSIT_MANUAL_ENTERED event naming this
    // row in the same transaction, the COMMIT fails. The service writes that event itself,
    // because the trigger leaves no choice about which event type it must be.
    const eventId = uniqueId('store-manual');
    const result = await withTx(db, (tx) => raw.store(tx, manualInput(eventId), operator(eventId)));

    expect(result.outcome).toBe('STORED');
    expect(result.message.rawMessageId).toMatch(/^\d+$/);
    expect(result.message.adaptorResult).toBe('RECEIVED');
    expect(result.message.processedAt).toBeNull();
    expect(result.message.enteredBy).toBe(DEV_OPERATOR_ID);

    const events = await auditEventsFor(eventId);
    expect(events).toHaveLength(1);
    expect(events[0]?.event_type).toBe('DEPOSIT_MANUAL_ENTERED');
    expect(events[0]?.object_table).toBe('raw.raw_message');
    expect(events[0]?.object_id).toBe(result.message.rawMessageId);
  });

  it('audits a webhook message as WEBHOOK_RECEIVED, not as a manual entry', async () => {
    // DEPOSIT_MANUAL_ENTERED is human_only in `audit.dict_event_type`; a webhook has no human,
    // and claiming one would make the audit trail say an operator typed a deposit nobody typed.
    const eventId = uniqueId('store-webhook');
    const result = await withTx(db, (tx) =>
      raw.store(
        tx,
        {
          channelCode: webhook.channelCode,
          sourceAddress: webhook.sourceAddress,
          eventId,
          payloadText: '{"id":"evt_1"}',
          payload: { id: 'evt_1' },
        },
        { userId: SYSTEM_USER_ID, requestId: eventId },
      ),
    );

    expect(result.outcome).toBe('STORED');
    expect(result.message.enteredBy).toBeNull();
    const events = await auditEventsFor(eventId);
    expect(events[0]?.event_type).toBe('WEBHOOK_RECEIVED');
    expect(events[0]?.category).toBe('SYSTEM');
  });

  it('reports a repeat of the same source and event id as a duplicate, storing nothing', async () => {
    // The adaptor spec calls this outcome "Discarded: Nothing stored". A provider replaying a
    // webhook is normal, so it is a return value and not an exception.
    const eventId = uniqueId('store-dup');
    const first = await withTx(db, (tx) => raw.store(tx, manualInput(eventId), operator(eventId)));

    const secondRequest = uniqueId('store-dup-again');
    const second = await withTx(db, (tx) =>
      raw.store(tx, manualInput(eventId), operator(secondRequest)),
    );

    expect(second.outcome).toBe('DUPLICATE');
    expect(second.message.rawMessageId).toBe(first.message.rawMessageId);

    const stored = await db
      .selectFrom('raw.raw_message')
      .select('raw_message_id')
      .where('event_id', '=', eventId)
      .execute();
    expect(stored).toHaveLength(1);
    // A discarded message is not an event worth auditing: nothing changed.
    expect(await auditEventsFor(secondRequest)).toHaveLength(0);
  });

  it('keeps the payload text exactly as it arrived, byte for byte', async () => {
    // `payload_text` is the evidence shown to a provider in a dispute. Re-serialising the
    // parsed form would silently reorder keys, drop whitespace and renormalise unicode.
    const eventId = uniqueId('store-exact');
    const payloadText =
      '{\n  "amount" : "250.50",\r\n  "name": "Hörbuch  Ltd",\n  "z": 1, "a": 2\n}';
    const result = await withTx(db, (tx) =>
      raw.store(
        tx,
        { ...manualInput(eventId), payloadText, payload: JSON.parse(payloadText) },
        operator(eventId),
      ),
    );

    const row = await db
      .selectFrom('raw.raw_message')
      .select(['payload_text', 'payload'])
      .where('raw_message_id', '=', result.message.rawMessageId)
      .executeTakeFirstOrThrow();
    expect(row.payload_text).toBe(payloadText);
    // The jsonb copy is for querying, so key order and whitespace are expected to be lost.
    expect(row.payload).toEqual({ amount: '250.50', name: 'Hörbuch  Ltd', z: 1, a: 2 });
  });

  it('never writes the payload into the audit event', async () => {
    // The guide, section 10: "full bodies stay in raw/stp". The audit event points at the row.
    const eventId = uniqueId('store-no-payload');
    await withTx(db, (tx) =>
      raw.store(
        tx,
        {
          ...manualInput(eventId),
          payloadText: '{"iban":"GB29NWBK60161331926819"}',
          payload: { iban: 'GB29NWBK60161331926819' },
        },
        operator(eventId),
      ),
    );

    const [event] = await auditEventsFor(eventId);
    expect(JSON.stringify(event?.after_data)).not.toContain('GB29NWBK60161331926819');
    expect(JSON.stringify(event?.after_data)).toContain(eventId);
  });

  it('refuses a manual entry by a user without DEPOSIT_MANUAL_ENTRY, as a permission error', async () => {
    // `raw.check_manual_entry` raises with ERRCODE insufficient_privilege. mia is an ADMIN and
    // does hold it, so the seeded user without it is the SYSTEM user — which `ck_raw_entered_by_human`
    // refuses for a different reason. A viewer is the real case, so one is made here.
    const eventId = uniqueId('store-no-perm');
    const viewerId = await createViewer();

    const error = await withTx(db, (tx) =>
      raw.store(tx, { ...manualInput(eventId), enteredBy: viewerId }, operator(eventId)),
    ).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).status).toBe(403);
    expect((error as ApiError).code).toBe('PERMISSION_DENIED');
  });

  it('refuses a manual entry with no enterer named, and says that is what is missing', async () => {
    // `ck_raw_entered_by`: (channel = MANUAL) = (entered_by IS NOT NULL). An unattributed
    // manual deposit is the one thing the audit trail cannot tolerate.
    //
    // Left to the database the answer is 403: `raw.check_manual_entry` runs before the check
    // constraint and `iam.has_permission(NULL, ...)` is false, so a missing field is reported
    // as a permission problem. An operator told "you do not have permission" when the real
    // fault is a field the API failed to send would go and ask an admin for a role they
    // already have. The service checks it first so the answer names the actual problem.
    const eventId = uniqueId('store-no-enterer');
    const error = await withTx(db, (tx) =>
      raw.store(tx, { ...manualInput(eventId), enteredBy: null }, operator(eventId)),
    ).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).status).toBe(422);
    expect((error as ApiError).code).toBe('MANUAL_ENTRY_NEEDS_OPERATOR');
  });

  it('refuses a webhook message that names an enterer', async () => {
    // The other half of ck_raw_entered_by. A webhook attributed to a person would let an
    // automated push look like a human decision.
    const eventId = uniqueId('store-webhook-enterer');
    const error = await withTx(db, (tx) =>
      raw.store(
        tx,
        {
          channelCode: webhook.channelCode,
          sourceAddress: webhook.sourceAddress,
          eventId,
          payloadText: '{}',
          payload: {},
          enteredBy: DEV_OPERATOR_ID,
        },
        operator(eventId),
      ),
    ).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).status).toBe(422);
    expect((error as ApiError).code).toBe('WEBHOOK_CANNOT_NAME_OPERATOR');
  });

  it('refuses a source address that is not registered for the channel', async () => {
    // `fk_raw_message_source`. A push from an unregistered sender is how a forged webhook
    // arrives, so it must not be storable.
    const eventId = uniqueId('store-bad-source');
    const error = await withTx(db, (tx) =>
      raw.store(
        tx,
        { ...manualInput(eventId), sourceAddress: 'not-registered' },
        operator(eventId),
      ),
    ).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).code).toBe('REFERENCE_NOT_FOUND');
  });

  /**
   * `stp.dict_channel_status`: DISABLED means "pushes are rejected; no new data". Nothing
   * enforced it, so switching off a channel — or a sender address that had been compromised —
   * changed nothing at all.
   */
  const storeFrom = (source: { channelCode: string; sourceAddress: string }, eventId: string) =>
    withTx(db, (tx) =>
      raw.store(
        tx,
        { ...source, eventId, payloadText: '{"id":"evt"}', payload: { id: 'evt' } },
        { userId: SYSTEM_USER_ID, requestId: eventId },
      ),
    ).catch((e: unknown) => e);

  it('refuses a message from a channel that is switched off', async () => {
    const off = await registerTestChannel('TESTWHOFF', 'webhook-off.test');
    await db
      .updateTable('stp.channel')
      .set({ status: 'DISABLED' })
      .where('channel_code', '=', off.channelCode)
      .execute();

    const error = await storeFrom(off, uniqueId('store-channel-off'));
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).code).toBe('CHANNEL_DISABLED');
  });

  it('refuses a message from a sender address that is switched off', async () => {
    const source = await registerTestChannel('TESTWHSRC', 'webhook-source-off.test');
    await db
      .updateTable('stp.channel_source')
      .set({ status: 'DISABLED' })
      .where('source_address', '=', source.sourceAddress)
      .execute();

    const error = await storeFrom(source, uniqueId('store-source-off'));
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).code).toBe('SOURCE_DISABLED');
  });
});

describe('RawMessageService state changes', () => {
  /** Stores a RECEIVED manual message and returns its id. */
  async function stored(label: string): Promise<string> {
    const eventId = uniqueId(label);
    const r = await withTx(db, (tx) => raw.store(tx, manualInput(eventId), operator(eventId)));
    return r.message.rawMessageId;
  }

  const resultOf = (id: string) =>
    db
      .selectFrom('raw.raw_message')
      .select(['adaptor_result', 'processed_at'])
      .where('raw_message_id', '=', id)
      .executeTakeFirstOrThrow();

  it('marks a message converted and stamps when it was processed', async () => {
    const id = await stored('mark-converted');
    await withTx(db, async (tx) => {
      await writeMinimalDeposit(tx, id);
      await raw.markConverted(tx, id);
    });
    const row = await resultOf(id);
    expect(row.adaptor_result).toBe('CONVERTED');
    // `ck_raw_message_processed` ties the two together; the service must not leave it null.
    expect(row.processed_at).not.toBeNull();
  });

  /**
   * Richie, 2026-10-08: a stored message must never be left pointing at a transaction that
   * does not exist. `trg_raw_converted_has_deposit` (migration 20261008000002) enforces the
   * equivalence at COMMIT, so the application cannot mark a message converted and then fail to
   * write the deposit — in either order, and whatever the bug.
   */
  it('refuses to mark a message converted with no deposit behind it', async () => {
    const id = await stored('mark-converted-orphan');
    await expect(withTx(db, (tx) => raw.markConverted(tx, id))).rejects.toThrow(
      /CONVERTED but has no deposit/i,
    );
    // The message is untouched: still awaiting processing, not silently half-converted.
    expect((await resultOf(id)).adaptor_result).toBe('RECEIVED');
  });

  it('refuses a deposit written against a message that is not converted', async () => {
    // The other direction of the same rule. A deposit hanging off a RECEIVED or PARSE_FAILED
    // message is as inconsistent as a CONVERTED message with no deposit.
    const id = await stored('deposit-orphan');
    await expect(withTx(db, (tx) => writeMinimalDeposit(tx, id))).rejects.toThrow(
      /has a deposit transaction but is not CONVERTED/i,
    );
  });

  it('marks a message ignored, for a push that is not a completed deposit', async () => {
    const id = await stored('mark-ignored');
    await withTx(db, (tx) => raw.markIgnored(tx, id));
    expect((await resultOf(id)).adaptor_result).toBe('IGNORED');
  });

  it('records the adaptor error in the same call that marks a message parse-failed', async () => {
    // `raw.check_parse_failed_listed` is deferred: PARSE_FAILED without a `raw.adaptor_error`
    // row fails at COMMIT. Splitting these into two methods would let a caller write a state
    // the database refuses, so one method does both.
    const id = await stored('mark-parse-failed');
    await withTx(db, (tx) =>
      raw.markParseFailed(tx, id, {
        adaptorVersion: 'manual-1',
        errorMessage: 'amount missing from payload',
      }),
    );

    expect((await resultOf(id)).adaptor_result).toBe('PARSE_FAILED');
    const errors = await db
      .selectFrom('raw.adaptor_error')
      .select(['resolution', 'error_message', 'adaptor_version'])
      .where('raw_message_id', '=', id)
      .execute();
    expect(errors).toHaveLength(1);
    expect(errors[0]?.resolution).toBe('OPEN');
    expect(errors[0]?.error_message).toBe('amount missing from payload');
  });

  it('refuses to mark a message parse-failed twice, and records only one error', async () => {
    // Two rules could stop this: the state check in the service, and `ux_adaptor_error_open`
    // in the database. The state check is reached first, which is the better of the two — it
    // fails before writing anything. The constraint stays as the backstop for the path an
    // operator will take later, where a reprocessed message gets a second error after the
    // first is closed.
    const id = await stored('mark-parse-failed-twice');
    const fail = () =>
      withTx(db, (tx) =>
        raw.markParseFailed(tx, id, { adaptorVersion: 'manual-1', errorMessage: 'again' }),
      );
    await fail();

    const error = await fail().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).code).toBe('RAW_MESSAGE_ALREADY_PROCESSED');

    const errors = await db
      .selectFrom('raw.adaptor_error')
      .select('error_id')
      .where('raw_message_id', '=', id)
      .execute();
    expect(errors).toHaveLength(1);
  });

  it('cannot change a message that was already processed', async () => {
    // A message is processed once. Re-processing it would mean a second deposit from one push.
    // IGNORED is used rather than CONVERTED because CONVERTED now requires a deposit to exist
    // (trg_raw_converted_has_deposit), and the rule under test here is the state guard.
    const id = await stored('mark-twice');
    await withTx(db, (tx) => raw.markIgnored(tx, id));

    const error = await withTx(db, (tx) => raw.markIgnored(tx, id)).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).code).toBe('RAW_MESSAGE_ALREADY_PROCESSED');
    expect((error as ApiError).status).toBe(409);
  });

  it('reports a missing message rather than silently doing nothing', async () => {
    const error = await withTx(db, (tx) => raw.markConverted(tx, '999999999')).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).status).toBe(404);
    expect((error as ApiError).code).toBe('RAW_MESSAGE_NOT_FOUND');
  });

  it('refuses to change a stored payload at all', async () => {
    // `trg_raw_message_frozen`. The module exposes no way to do this; the test goes straight
    // to SQL to prove the database stops it even then, because that is the guarantee the rest
    // of the system relies on.
    const id = await stored('frozen');
    await expect(
      db
        .updateTable('raw.raw_message')
        .set({ payload_text: 'tampered' })
        .where('raw_message_id', '=', id)
        .execute(),
    ).rejects.toThrow(/cannot change after it is stored/);
  });
});

describe('RawMessageService.findById', () => {
  it('returns the message without its payload', async () => {
    // The payload is the sensitive part. Reading it is a separate, audited call, so no caller
    // can pass a raw message around with the account numbers attached by accident.
    const eventId = uniqueId('find');
    const { message } = await withTx(db, (tx) =>
      raw.store(tx, manualInput(eventId), operator(eventId)),
    );

    const found = await raw.findById(db, message.rawMessageId);
    expect(found?.eventId).toBe(eventId);
    expect(found).not.toHaveProperty('payload');
    expect(found).not.toHaveProperty('payloadText');
  });

  it('returns null for a message that does not exist', async () => {
    expect(await raw.findById(db, '999999999')).toBeNull();
  });
});

describe('RawMessageService.revealPayload', () => {
  it('returns the payload and records a sensitive view', async () => {
    // `CLAUDE.md`: the raw message reveal is a logged sensitive view. The point of the log is
    // that someone can later ask who read a customer's account details.
    const eventId = uniqueId('reveal');
    const { message } = await withTx(db, (tx) =>
      raw.store(tx, manualInput(eventId), operator(eventId)),
    );

    const requestId = uniqueId('reveal-request');
    const sessionId = await openTestSession();
    const revealed = await withTx(db, (tx) =>
      raw.revealPayload(tx, message.rawMessageId, {
        userId: DEV_OPERATOR_ID,
        requestId,
        sessionId,
      }),
    );

    expect(revealed.payloadText).toBe(manualInput(eventId).payloadText);

    const [event] = await auditEventsFor(requestId);
    expect(event?.event_type).toBe('SENSITIVE_VIEWED');
    expect(event?.category).toBe('DATA_VIEW');
    expect(event?.object_table).toBe('raw.raw_message');
    expect(event?.object_id).toBe(message.rawMessageId);
  });

  it('refuses to reveal a message that does not exist, and logs nothing', async () => {
    const requestId = uniqueId('reveal-missing');
    const sessionId = await openTestSession();
    const error = await withTx(db, (tx) =>
      raw.revealPayload(tx, '999999999', { userId: DEV_OPERATOR_ID, requestId, sessionId }),
    ).catch((e: unknown) => e);

    expect((error as ApiError).status).toBe(404);
    expect(await auditEventsFor(requestId)).toHaveLength(0);
  });
});

/**
 * A human with no deposit permissions, created through the schema's own rules. VIEWER is a
 * built-in role, so no role has to be invented; `iam.bootstrap_open()` is what allows the
 * insert without an approval request.
 */
async function createViewer(): Promise<string> {
  const existing = await db
    .selectFrom('iam.user_account')
    .select('user_id')
    .where('username', '=', 'int_viewer')
    .executeTakeFirst();
  if (existing) return existing.user_id;

  const audit = new AuditService();
  return withTx(db, async (tx) => {
    const user = await tx
      .insertInto('iam.user_account')
      .values({
        user_id: '00000000-0000-7000-8000-00000000d003',
        user_type: 'HUMAN',
        username: 'int_viewer',
        display_name: 'Integration viewer',
        // ck_user_human_email: a HUMAN user must have one.
        email: 'viewer@example.invalid',
        status: 'ACTIVE',
        created_by: SYSTEM_USER_ID,
        updated_by: SYSTEM_USER_ID,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    await audit.record(tx, {
      actor: { userId: DEV_ADMIN_ID, requestId: 'int-viewer-setup' },
      eventType: 'RECORD_CREATED',
      objectTable: 'iam.user_account',
      objectId: user.user_id,
      after: { username: user.username },
    });

    const role = await tx
      .selectFrom('iam.role')
      .select('role_id')
      .where('role_code', '=', 'VIEWER')
      .executeTakeFirstOrThrow();
    await tx
      .insertInto('iam.user_role')
      .values({ user_id: user.user_id, role_id: role.role_id, granted_by: SYSTEM_USER_ID })
      .execute();
    await audit.record(tx, {
      actor: { userId: DEV_ADMIN_ID, requestId: 'int-viewer-setup' },
      eventType: 'RECORD_CREATED',
      objectTable: 'iam.user_role',
      objectId: user.user_id,
      after: { role: 'VIEWER' },
    });
    return user.user_id;
  });
}
