import type {
  AccountEvent,
  AccountEventsQuery,
  AccountEventsResult,
  CallRecord,
  Ledger,
} from '@stp/rooroo-ex-client';
import {
  closeTestDatabase,
  requireDevSeed,
  testDatabase,
  uniqueId,
} from '../../../test/db-harness';
import type { AccountEventsService } from '../account-events/account-events.service';
import { TransferEventLookup } from './transfer-event-lookup.service';

const db = testDatabase();
const LEDGER: Ledger = { provider: 'P', cptyOrg: 'ORG', cptyAccount: uniqueId('le') };
const EVIDENCE = { kind: 'QUERY', httpStatus: 200, result: 'SUCCESS' } as unknown as CallRecord;

function eventOf(over: Partial<AccountEvent> = {}): AccountEvent {
  return {
    eventType: 'Deposit',
    transactionId: uniqueId('tx'),
    ticket: null,
    externalTransactionId: uniqueId('ext'),
    notes: null,
    user: null,
    createdDate: new Date('2026-11-12T01:00:00Z'),
    amount: '1',
    balance: '-1',
    currency: 'AUD',
    ...over,
  };
}

function lookupWith(answer: AccountEventsResult) {
  const queries: AccountEventsQuery[] = [];
  const events = {
    fetch: async (q: AccountEventsQuery) => {
      queries.push(q);
      return answer;
    },
  } as unknown as AccountEventsService;
  return { lookup: new TransferEventLookup(db, events), queries };
}

const ok = (events: AccountEvent[]): AccountEventsResult => ({
  ok: true,
  events,
  evidence: EVIDENCE,
});
const ATTEMPT = new Date('2026-11-12T10:00:00Z');

async function stored(transactionId: string) {
  return db
    .selectFrom('stp.history_event')
    .select('transaction_id')
    .where('transaction_id', '=', transactionId)
    .executeTakeFirst();
}

beforeAll(requireDevSeed);
afterAll(closeTestDatabase);

describe('TransferEventLookup', () => {
  it('is FOUND when an event has the external id', async () => {
    const target = eventOf();
    const { lookup } = lookupWith(ok([eventOf(), target]));
    const r = await lookup.find({
      ledger: LEDGER,
      currency: 'AUD',
      externalTransactionId: target.externalTransactionId as string,
      attemptedAt: ATTEMPT,
    });
    expect(r).toMatchObject({ kind: 'FOUND', evidence: EVIDENCE });
    expect(r.kind === 'FOUND' && r.event.transactionId).toBe(target.transactionId);
  });

  it('is ABSENT when no event has it', async () => {
    const { lookup } = lookupWith(ok([eventOf()]));
    const r = await lookup.find({
      ledger: LEDGER,
      currency: 'AUD',
      externalTransactionId: 'nobody',
      attemptedAt: ATTEMPT,
    });
    expect(r.kind).toBe('ABSENT');
  });

  it('returns an event of the other type too: the caller judges it', async () => {
    const target = eventOf({ eventType: 'Withdraw', amount: '-1' });
    const { lookup } = lookupWith(ok([target]));
    const r = await lookup.find({
      ledger: LEDGER,
      currency: 'AUD',
      externalTransactionId: target.externalTransactionId as string,
      attemptedAt: ATTEMPT,
    });
    expect(r.kind).toBe('FOUND');
  });

  it("is UNAVAILABLE with the client's reason when the events cannot be read", async () => {
    const { lookup } = lookupWith({ ok: false, reason: 'Integral is down' });
    const r = await lookup.find({
      ledger: LEDGER,
      currency: 'AUD',
      externalTransactionId: 'x',
      attemptedAt: ATTEMPT,
    });
    expect(r).toEqual({ kind: 'UNAVAILABLE', reason: 'Integral is down' });
  });

  it('asks from one day before the attempt, for the transfer currency and account', async () => {
    const { lookup, queries } = lookupWith(ok([]));
    await lookup.find({
      ledger: LEDGER,
      currency: 'AUD',
      externalTransactionId: 'x',
      attemptedAt: ATTEMPT,
    });
    expect(queries).toEqual([{ ledger: LEDGER, currency: 'AUD', fromDate: '2026-11-11' }]);
  });

  it('stores the events it read, whether or not one matched', async () => {
    const a = eventOf();
    const b = eventOf();
    const { lookup } = lookupWith(ok([a, b]));
    await lookup.find({
      ledger: LEDGER,
      currency: 'AUD',
      externalTransactionId: 'nobody',
      attemptedAt: ATTEMPT,
    });
    expect(await stored(a.transactionId)).toBeDefined();
    expect(await stored(b.transactionId)).toBeDefined();
  });
});
