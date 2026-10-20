import { CONSOLE_SOURCE, MANUAL_CHANNEL } from '@stp/shared';
import {
  closeTestDatabase,
  DEV_OPERATOR_ID,
  registerTestChannel,
  requireDevSeed,
  testDatabase,
  uniqueId,
} from '../../../test/db-harness';
import { AuditService } from '../../common/audit/audit.service';
import { ApiError } from '../../common/db/pg-errors';
import { withTx } from '../../common/db/with-tx';
import { ManualAdaptor } from './adaptors/manual.adaptor';
import { IntakeService } from './intake.service';
import { RawMessageService } from './raw-message.service';

const db = testDatabase();
const audit = new AuditService();
const manual = new ManualAdaptor();
const intake = new IntakeService(new RawMessageService(audit), audit, [manual]);

beforeAll(async () => {
  await requireDevSeed();
  // A channel with no adaptor, to prove an unhandled channel keeps its message.
  await registerTestChannel('NOADAPTOR', 'noadaptor.test');
});
afterAll(closeTestDatabase);

/** The payload the console submits for a fiat manual entry. */
const manualPayload = (transactionId: string) => ({
  rail: 'FIAT',
  transactionId,
  amount: '250.50',
  currency: 'AUD',
  occurredAt: '2026-10-07T01:02:03.000Z',
  senderAccountName: 'Harbour Lane Capital',
  senderInstitutionCode: '062000',
  senderAccountNumber: '10482231',
});

const manualEntry = (transactionId: string, payload: unknown = manualPayload(transactionId)) => ({
  channelCode: MANUAL_CHANNEL,
  sourceAddress: CONSOLE_SOURCE,
  payloadText: JSON.stringify(payload),
  payload,
  enteredBy: DEV_OPERATOR_ID,
});

const actor = (requestId: string) => ({ userId: DEV_OPERATOR_ID, requestId });

const rawMessage = (id: string) =>
  db
    .selectFrom('raw.raw_message')
    .select(['adaptor_result', 'processed_at', 'event_id', 'received_at'])
    .where('raw_message_id', '=', id)
    .executeTakeFirstOrThrow();

const auditEvents = (requestId: string) =>
  db
    .selectFrom('audit.event_log')
    .select(['event_type', 'object_table', 'object_id'])
    .where('request_id', '=', requestId)
    .orderBy('event_id')
    .execute();

describe('IntakeService: the whole chain', () => {
  it('stores the original, converts it, and writes the deposit', async () => {
    const txnRef = uniqueId('intake-ok');
    const requestId = uniqueId('req-ok');
    const result = await withTx(db, (tx) =>
      intake.receive(tx, manualEntry(txnRef), actor(requestId)),
    );

    expect(result.outcome).toBe('CONVERTED');
    if (result.outcome !== 'CONVERTED') return;

    // The original is kept and marked.
    const raw = await rawMessage(result.rawMessageId);
    expect(raw.adaptor_result).toBe('CONVERTED');
    expect(raw.processed_at).not.toBeNull();

    // The deposit landed in the central table, ready for the match engine.
    const deposit = await db
      .selectFrom('stp.deposit_transaction')
      .select(['status', 'provider_txn_id', 'raw_message_id', 'amount', 'adaptor_version'])
      .where('txn_id', '=', result.txnId)
      .executeTakeFirstOrThrow();
    expect(deposit.status).toBe('NEW');
    expect(deposit.provider_txn_id).toBe(txnRef);
    expect(String(deposit.raw_message_id)).toBe(result.rawMessageId);
    // The version of the adaptor that converted it, whatever that is today.
    expect(deposit.adaptor_version).toBe(manual.adaptorVersion);

    // The sender account the match engine will look up, normalised by the database.
    const sender = await db
      .selectFrom('stp.deposit_transaction')
      .select(['sender_institution_code', 'sender_account_number'])
      .where('txn_id', '=', result.txnId)
      .executeTakeFirstOrThrow();
    expect(sender).toEqual({
      sender_institution_code: '062000',
      sender_account_number: '10482231',
    });
  });

  it('writes two audit events, one per object, so either id finds the entry', async () => {
    // Richie, 2026-10-08: two events. The raw-message event is the one the deferred trigger
    // requires; the deposit event is what makes a search by txn_id find this operation at all
    // — `ix_event_object` indexes (object_table, object_id).
    const requestId = uniqueId('req-audit');
    const result = await withTx(db, (tx) =>
      intake.receive(tx, manualEntry(uniqueId('intake-audit')), actor(requestId)),
    );
    if (result.outcome !== 'CONVERTED') throw new Error('expected CONVERTED');

    expect(await auditEvents(requestId)).toEqual([
      {
        event_type: 'DEPOSIT_MANUAL_ENTERED',
        object_table: 'raw.raw_message',
        object_id: result.rawMessageId,
      },
      {
        event_type: 'RECORD_CREATED',
        object_table: 'stp.deposit_transaction',
        object_id: result.txnId,
      },
    ]);
  });

  it('never puts an account number in the audit event', async () => {
    const requestId = uniqueId('req-mask');
    await withTx(db, (tx) =>
      intake.receive(tx, manualEntry(uniqueId('intake-mask')), actor(requestId)),
    );

    const rows = await db
      .selectFrom('audit.event_log')
      .select('after_data')
      .where('request_id', '=', requestId)
      .execute();
    const all = JSON.stringify(rows);
    expect(all).not.toContain('10482231');
    expect(all).toContain('2231'); // masked, still recognisable
  });

  it('generates the event id for a manual entry', async () => {
    // Requirement 2: the manual entry page's id is generated, not typed. Generated in the raw
    // layer so every caller gets the same format, and so a caller cannot supply a value that
    // collides with a real provider's event id.
    const result = await withTx(db, (tx) =>
      intake.receive(tx, manualEntry(uniqueId('intake-eventid')), actor(uniqueId('req-eventid'))),
    );
    if (result.outcome !== 'CONVERTED') throw new Error('expected CONVERTED');

    const raw = await rawMessage(result.rawMessageId);
    expect(raw.event_id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-/);
  });

  it('requires an event id from a channel, since that is the dedupe key', async () => {
    // A webhook without its provider's event id cannot be deduplicated, so a retry would be
    // stored and converted a second time. Refusing it is the only safe answer.
    const error = await withTx(db, (tx) =>
      intake.receive(
        tx,
        {
          channelCode: 'NOADAPTOR',
          sourceAddress: 'noadaptor.test',
          payloadText: '{}',
          payload: {},
        },
        { userId: DEV_OPERATOR_ID, requestId: uniqueId('req-noevent') },
      ),
    ).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).code).toBe('EVENT_ID_REQUIRED');
  });

  it('records the real moment a message arrived, not when the transaction opened', async () => {
    // Requirement 2. `received_at` defaults to now(), which in PostgreSQL is the TRANSACTION
    // start time: a handler that verifies a signature and reads the database before storing
    // would record a time earlier than the arrival, and several messages stored in one
    // transaction would all share it.
    const receivedAt = new Date('2026-10-08T07:08:09.123Z');
    const result = await withTx(db, (tx) =>
      intake.receive(
        tx,
        { ...manualEntry(uniqueId('intake-when')), receivedAt },
        actor(uniqueId('req-when')),
      ),
    );
    if (result.outcome !== 'CONVERTED') throw new Error('expected CONVERTED');

    expect((await rawMessage(result.rawMessageId)).received_at).toEqual(receivedAt);
  });

  it('reports a replayed message as a duplicate without converting it twice', async () => {
    // The adaptor spec's "Discarded" outcome, and requirement 3.
    const eventId = uniqueId('intake-replay');
    const first = await withTx(db, (tx) =>
      intake.receive(
        tx,
        { ...manualEntry(uniqueId('intake-replay-txn')), eventId },
        actor(uniqueId('req-replay-1')),
      ),
    );
    if (first.outcome !== 'CONVERTED') throw new Error('expected CONVERTED');

    const second = await withTx(db, (tx) =>
      intake.receive(
        tx,
        { ...manualEntry(uniqueId('intake-replay-txn-2')), eventId },
        actor(uniqueId('req-replay-2')),
      ),
    );

    expect(second.outcome).toBe('DUPLICATE');
    expect(second.rawMessageId).toBe(first.rawMessageId);
    // One deposit, not two.
    const deposits = await db
      .selectFrom('stp.deposit_transaction')
      .select('txn_id')
      .where('raw_message_id', '=', first.rawMessageId)
      .execute();
    expect(deposits).toHaveLength(1);
  });
});

describe('IntakeService: when conversion fails', () => {
  it('keeps the original, marks it PARSE_FAILED and records the error', async () => {
    // Richie, 2026-10-08: keep the record rather than rolling back, so "what did the operator
    // try" is answerable. The raw message is frozen once stored, so this is a permanent record.
    const requestId = uniqueId('req-parse');
    const result = await withTx(db, (tx) =>
      intake.receive(
        tx,
        manualEntry('unused', { ...manualPayload('TX-BAD'), amount: '0' }),
        actor(requestId),
      ),
    );

    expect(result.outcome).toBe('PARSE_FAILED');
    if (result.outcome !== 'PARSE_FAILED') return;
    expect(result.errorMessage).toMatch(/amount/i);

    const raw = await rawMessage(result.rawMessageId);
    expect(raw.adaptor_result).toBe('PARSE_FAILED');
    expect(raw.processed_at).not.toBeNull();

    // `raw.check_parse_failed_listed` is deferred and would have refused the COMMIT without
    // this row, so its presence is also proof the transaction was allowed to commit.
    const errors = await db
      .selectFrom('raw.adaptor_error')
      .select(['resolution', 'error_message', 'adaptor_version'])
      .where('raw_message_id', '=', result.rawMessageId)
      .execute();
    expect(errors).toHaveLength(1);
    expect(errors[0]?.resolution).toBe('OPEN');
    expect(errors[0]?.adaptor_version).toBe(manual.adaptorVersion);

    // No deposit was written.
    const deposits = await db
      .selectFrom('stp.deposit_transaction')
      .select('txn_id')
      .where('raw_message_id', '=', result.rawMessageId)
      .execute();
    expect(deposits).toEqual([]);
  });

  it('records a failure the database found, rolling back only the deposit', async () => {
    /**
     * The case the savepoint exists for. The adaptor cannot catch an institution code of the
     * wrong length — that is `customer.check_account_parts`'s job, and it raises during the
     * deposit write, after the raw message has already been inserted. Without a savepoint the whole
     * transaction would abort and the record of the attempt would be lost; with one, the
     * deposit write is undone and the message is marked PARSE_FAILED.
     */
    const requestId = uniqueId('req-bad-institution');
    const result = await withTx(db, (tx) =>
      intake.receive(
        tx,
        manualEntry('unused', {
          ...manualPayload(uniqueId('intake-bad-institution')),
          senderInstitutionCode: '12',
        }),
        actor(requestId),
      ),
    );

    expect(result.outcome).toBe('PARSE_FAILED');
    if (result.outcome !== 'PARSE_FAILED') return;
    expect(result.errorMessage).toMatch(/Institution code is not valid/);

    expect((await rawMessage(result.rawMessageId)).adaptor_result).toBe('PARSE_FAILED');
    const errors = await db
      .selectFrom('raw.adaptor_error')
      .select('error_id')
      .where('raw_message_id', '=', result.rawMessageId)
      .execute();
    expect(errors).toHaveLength(1);
  });

  it('keeps a message from a channel with no adaptor instead of losing it', async () => {
    // A channel registered in the database but not yet coded. Throwing would roll back the
    // store and lose the provider's event; this way the message is kept and the problem is
    // visible in raw.adaptor_error.
    const requestId = uniqueId('req-noadaptor');
    const result = await withTx(db, (tx) =>
      intake.receive(
        tx,
        {
          channelCode: 'NOADAPTOR',
          sourceAddress: 'noadaptor.test',
          eventId: uniqueId('intake-noadaptor'),
          payloadText: '{"anything":1}',
          payload: { anything: 1 },
        },
        { userId: DEV_OPERATOR_ID, requestId },
      ),
    );

    expect(result.outcome).toBe('PARSE_FAILED');
    if (result.outcome !== 'PARSE_FAILED') return;
    expect(result.errorMessage).toMatch(/no adaptor/i);
    expect((await rawMessage(result.rawMessageId)).adaptor_result).toBe('PARSE_FAILED');
  });

  it('stores nothing at all when the transaction id is already used', async () => {
    /**
     * `CLAUDE.md` is explicit: "A repeated transaction ID on MANUAL returns 409
     * DUPLICATE_TRANSACTION_ID and stores nothing." So this failure is NOT caught by the
     * savepoint — it propagates, the whole transaction rolls back, and no raw message
     * survives. That is the opposite of the parse-failure case above, deliberately: a parse
     * failure is a record of an attempt worth keeping, while a duplicate is an attempt the
     * system already has a complete record of.
     */
    const txnRef = uniqueId('intake-dup-txn');
    await withTx(db, (tx) => intake.receive(tx, manualEntry(txnRef), actor(uniqueId('req-dup-1'))));

    const secondEventId = uniqueId('intake-dup-event');
    const error = await withTx(db, (tx) =>
      intake.receive(
        tx,
        { ...manualEntry(txnRef), eventId: secondEventId },
        actor(uniqueId('req-dup-2')),
      ),
    ).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).code).toBe('DUPLICATE_TRANSACTION_ID');
    expect((error as ApiError).status).toBe(409);

    // Nothing stored: no raw message, so no PARSE_FAILED row and no adaptor error either.
    const messages = await db
      .selectFrom('raw.raw_message')
      .select('raw_message_id')
      .where('event_id', '=', secondEventId)
      .execute();
    expect(messages).toEqual([]);
  });

  it('stores nothing when a manual crypto deposit repeats a transaction hash', async () => {
    // trg_txn_manual_crypto_hash raises with unique_violation, so it takes the same path as a
    // duplicate transaction id: one on-chain transfer is one deposit.
    const txHash = `0x${uniqueId('h').replaceAll('-', '')}`;
    const cryptoPayload = (transactionId: string) => ({
      rail: 'CRYPTO',
      transactionId,
      amount: '1000',
      currency: 'USDT_ERC20',
      occurredAt: '2026-10-07T01:02:03.000Z',
      network: 'ETHEREUM',
      txHash,
      senderAddress: '0xab00000000000000000000000000000000001234',
    });

    const first = uniqueId('intake-hash-1');
    await withTx(db, (tx) =>
      intake.receive(
        tx,
        manualEntry('unused', cryptoPayload(first)),
        actor(uniqueId('req-hash-1')),
      ),
    );

    const secondEventId = uniqueId('intake-hash-event-2');
    const error = await withTx(db, (tx) =>
      intake.receive(
        tx,
        {
          ...manualEntry('unused', cryptoPayload(uniqueId('intake-hash-2'))),
          eventId: secondEventId,
        },
        actor(uniqueId('req-hash-2')),
      ),
    ).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).status).toBe(409);
    expect((error as ApiError).code).toBe('DUPLICATE_TX_HASH');

    const messages = await db
      .selectFrom('raw.raw_message')
      .select('raw_message_id')
      .where('event_id', '=', secondEventId)
      .execute();
    expect(messages).toEqual([]);
  });
});
