import { CONSOLE_SOURCE, MANUAL_CHANNEL } from '@stp/shared';
import {
  closeTestDatabase,
  DEV_OPERATOR_ID,
  requireDevSeed,
  testDatabase,
  uniqueId,
} from '../../../test/db-harness';
import { AuditService } from '../../common/audit/audit.service';
import { withTx } from '../../common/db/with-tx';
import { ManualAdaptor } from './adaptors/manual.adaptor';
import { IntakeService } from './intake.service';
import { RawMessageService } from './raw-message.service';

const db = testDatabase();
const audit = new AuditService();
const rawMessages = new RawMessageService(audit);
const intake = new IntakeService(rawMessages, audit, [new ManualAdaptor()]);

beforeAll(requireDevSeed);
afterAll(closeTestDatabase);

const payload = (transactionId: string) => ({
  rail: 'FIAT',
  transactionId,
  amount: '250.50',
  currency: 'AUD',
  occurredAt: '2026-10-07T01:02:03.000Z',
  senderInstitutionCode: '062000',
  senderAccountNumber: '10482231',
});

const entry = (p: unknown) => ({
  channelCode: MANUAL_CHANNEL,
  sourceAddress: CONSOLE_SOURCE,
  payloadText: JSON.stringify(p),
  payload: p,
  enteredBy: DEV_OPERATOR_ID,
});

/**
 * Richie, 2026-10-08: stored original data must never be a dead end — it must always be
 * possible to say where its transaction is, or why there is not one. `trace` is that answer in
 * one call, and it is what the Inbound page will show.
 */
describe('RawMessageService.trace', () => {
  it('points a converted message at its transaction', async () => {
    const result = await withTx(db, (tx) =>
      intake.receive(tx, entry(payload(uniqueId('trace-ok'))), {
        userId: DEV_OPERATOR_ID,
        requestId: uniqueId('req-trace-ok'),
      }),
    );
    if (result.outcome !== 'CONVERTED') throw new Error('expected CONVERTED');

    const trace = await rawMessages.trace(db, result.rawMessageId);
    expect(trace).toMatchObject({
      rawMessageId: result.rawMessageId,
      adaptorResult: 'CONVERTED',
      txnId: result.txnId,
      accountedFor: true,
      openError: null,
    });
    expect(trace?.depositStatus).toBe('NEW');
  });

  it('explains a parse failure instead of leaving a dead end', async () => {
    const result = await withTx(db, (tx) =>
      intake.receive(tx, entry({ ...payload('TX-X'), amount: '0' }), {
        userId: DEV_OPERATOR_ID,
        requestId: uniqueId('req-trace-bad'),
      }),
    );
    if (result.outcome !== 'PARSE_FAILED') throw new Error('expected PARSE_FAILED');

    const trace = await rawMessages.trace(db, result.rawMessageId);
    expect(trace?.adaptorResult).toBe('PARSE_FAILED');
    expect(trace?.txnId).toBeNull();
    // No transaction, but the absence is explained — which is the difference that matters.
    expect(trace?.accountedFor).toBe(true);
    expect(trace?.openError).toMatch(/amount/i);
  });

  it('marks a message still awaiting processing as not yet accounted for', async () => {
    // Stored but not processed: the one state where "no transaction" has no explanation yet.
    // This is what a sweeper would pick up, and what a health check should report on.
    const eventId = uniqueId('trace-pending');
    const stored = await withTx(db, (tx) =>
      rawMessages.store(
        tx,
        {
          channelCode: MANUAL_CHANNEL,
          sourceAddress: CONSOLE_SOURCE,
          eventId,
          payloadText: '{}',
          payload: {},
          enteredBy: DEV_OPERATOR_ID,
        },
        { userId: DEV_OPERATOR_ID, requestId: eventId },
      ),
    );

    const trace = await rawMessages.trace(db, stored.message.rawMessageId);
    expect(trace?.adaptorResult).toBe('RECEIVED');
    expect(trace?.txnId).toBeNull();
    expect(trace?.accountedFor).toBe(false);
  });

  it('returns null for a message id that does not exist', async () => {
    expect(await rawMessages.trace(db, '999999999')).toBeNull();
  });
});

describe('RawMessageService.countUnaccounted', () => {
  it('counts only messages whose missing transaction has no explanation', async () => {
    // A converted message and a parse-failed one are both accounted for, so neither counts.
    // Scoped by channel and a cutoff so the assertion does not depend on what other tests in
    // this database have left behind.
    const before = new Date();
    await withTx(db, (tx) =>
      intake.receive(tx, entry(payload(uniqueId('trace-count-ok'))), {
        userId: DEV_OPERATOR_ID,
        requestId: uniqueId('req-count-ok'),
      }),
    );
    await withTx(db, (tx) =>
      intake.receive(tx, entry({ ...payload('TX-Y'), amount: '0' }), {
        userId: DEV_OPERATOR_ID,
        requestId: uniqueId('req-count-bad'),
      }),
    );
    expect(await rawMessages.countUnaccounted(db, before)).toBe(0);

    // One stored and left unprocessed does count.
    const eventId = uniqueId('trace-count-pending');
    await withTx(db, (tx) =>
      rawMessages.store(
        tx,
        {
          channelCode: MANUAL_CHANNEL,
          sourceAddress: CONSOLE_SOURCE,
          eventId,
          payloadText: '{}',
          payload: {},
          enteredBy: DEV_OPERATOR_ID,
        },
        { userId: DEV_OPERATOR_ID, requestId: eventId },
      ),
    );
    expect(await rawMessages.countUnaccounted(db, before)).toBe(1);
  });
});
