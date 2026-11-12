import request from 'supertest';
import type { AccountEvent, Ledger } from '@stp/rooroo-ex-client';
import { withTx } from '../src/common/db/with-tx';
import {
  listSyncTargets,
  recordBackfill,
  recordSyncRun,
  upsertEvents,
} from '../src/modules/history-events/history-event.repository';
import { closeTestDatabase, createTestCustomer, testDatabase, uniqueId } from './db-harness';
import { as, bootApp, type TestApp } from './withdrawal-fixtures';

const db = testDatabase();
let t: TestApp;

beforeAll(async () => {
  t = await bootApp();
});
afterAll(async () => {
  await t.close();
  await closeTestDatabase();
});

function eventAt(createdDate: string, over: Partial<AccountEvent> = {}): AccountEvent {
  return {
    eventType: 'Deposit',
    transactionId: uniqueId('tx'),
    ticket: null,
    externalTransactionId: uniqueId('ext'),
    notes: null,
    user: 'BrokerUser1',
    createdDate: new Date(createdDate),
    amount: '1.5',
    balance: '-1.5',
    currency: 'ETH',
    ...over,
  };
}

/** A customer ledger of its own, so a filter on its organisation selects only what a test stored. */
async function ledgerWith(events: AccountEvent[], org = uniqueId('HORG')): Promise<Ledger> {
  const ledger = (
    await createTestCustomer({
      ledger: { provider: 'P', cptyOrg: org, cptyAccount: uniqueId('le') },
    })
  ).ledger as Ledger;
  await withTx(db, (tx) => upsertEvents(tx, ledger, events, new Date('2026-11-12T01:00:00Z')));
  return ledger;
}

interface ListBody {
  events: { transactionId: string; amount: string; currency: string; sourceStp: boolean }[];
  total: number;
  lastRefreshedAt: string | null;
}

async function list(query: string): Promise<ListBody> {
  const res = await as(t, 'lena').get(`/api/v1/history-events?${query}`).expect(200);
  return res.body as ListBody;
}

describe('GET /api/v1/history-events', () => {
  it('filters cptyOrg by contains, ignoring case, and treats % literally', async () => {
    const e = eventAt('2026-11-12T01:00:00Z');
    const org = `MixedCase-${uniqueId('x')}`;
    await ledgerWith([e], org);

    const hit = await list(`cptyOrg=${encodeURIComponent(org.toLowerCase().slice(0, 25))}`);
    expect(hit.events.map((x) => x.transactionId)).toEqual([e.transactionId]);

    const wild = await list(`cptyOrg=${encodeURIComponent('%')}`);
    expect(wild.total).toBe(0);
    const underscore = await list(`cptyOrg=${encodeURIComponent('_')}`);
    expect(underscore.events.some((x) => x.transactionId === e.transactionId)).toBe(false);
  });

  it('filters by currency and an inclusive day range', async () => {
    const eth = eventAt('2026-11-10T12:00:00Z');
    const usd = eventAt('2026-11-11T12:00:00Z', { currency: 'USD' });
    const late = eventAt('2026-11-12T23:59:59Z', { currency: 'USD' });
    const out = eventAt('2026-11-13T00:00:00Z', { currency: 'USD' });
    const org = uniqueId('HORG');
    await ledgerWith([eth, usd, late, out], org);

    const byCurrency = await list(`cptyOrg=${org}&currency=USD`);
    expect(byCurrency.total).toBe(3);
    const range = await list(`cptyOrg=${org}&fromDate=2026-11-11&toDate=2026-11-12`);
    expect(range.events.map((x) => x.transactionId).sort()).toEqual(
      [usd.transactionId, late.transactionId].sort(),
    );
  });

  it('filters by the external transaction id: contains, ignoring case, % literal', async () => {
    const a = eventAt('2026-11-12T01:00:00Z', { externalTransactionId: 'RooRoo_STP_AbC123' });
    const b = eventAt('2026-11-12T02:00:00Z', { externalTransactionId: 'SOMETHING-ELSE' });
    const none = eventAt('2026-11-12T03:00:00Z', { externalTransactionId: null });
    const org = uniqueId('HORG');
    await ledgerWith([a, b, none], org);

    const hit = await list(`cptyOrg=${org}&externalTransactionId=stp_abc`);
    expect(hit.events.map((x) => x.transactionId)).toEqual([a.transactionId]);
    expect(
      (await list(`cptyOrg=${org}&externalTransactionId=${encodeURIComponent('%')}`)).total,
    ).toBe(0);
    // Together with the other conditions.
    expect((await list(`cptyOrg=${org}&externalTransactionId=else&currency=USD`)).total).toBe(0);
    expect((await list(`cptyOrg=${org}&externalTransactionId=else&currency=ETH`)).total).toBe(1);
  });

  it('export takes the external transaction id too', async () => {
    const a = eventAt('2026-11-12T01:00:00Z', { externalTransactionId: 'EXPORT-ME-1' });
    const b = eventAt('2026-11-12T02:00:00Z', { externalTransactionId: 'LEAVE-ME-2' });
    const org = uniqueId('HORG');
    await ledgerWith([a, b], org);
    const res = await as(t, 'lena')
      .get(`/api/v1/history-events/export?cptyOrg=${org}&externalTransactionId=export-me`)
      .buffer(true)
      .expect(200);
    expect(res.text).toContain(a.transactionId);
    expect(res.text).not.toContain(b.transactionId);
  });

  it('filters by several currencies at once', async () => {
    const eth = eventAt('2026-11-10T12:00:00Z');
    const usd = eventAt('2026-11-11T12:00:00Z', { currency: 'USD' });
    const aud = eventAt('2026-11-12T12:00:00Z', { currency: 'AUD' });
    const org = uniqueId('HORG');
    await ledgerWith([eth, usd, aud], org);

    const two = await list(`cptyOrg=${org}&currency=ETH,USD`);
    expect(two.events.map((x) => x.transactionId).sort()).toEqual(
      [eth.transactionId, usd.transactionId].sort(),
    );
    // Spaces and repeats are harmless; an empty list means every currency.
    expect((await list(`cptyOrg=${org}&currency=${encodeURIComponent(' ETH , ETH ')}`)).total).toBe(
      1,
    );
    expect((await list(`cptyOrg=${org}&currency=`)).total).toBe(3);
  });

  it('with exact, matches the account itself and not every account whose name contains it', async () => {
    const org = uniqueId('HORG');
    const mine = await ledgerWith([eventAt('2026-11-12T01:00:00Z')], org);
    // Another account whose organisation and legal entity merely CONTAIN the first one's.
    const longer = (
      await createTestCustomer({
        ledger: { provider: 'P', cptyOrg: `${org}-2`, cptyAccount: `${mine.cptyAccount}-2` },
      })
    ).ledger as Ledger;
    await withTx(db, (tx) =>
      upsertEvents(tx, longer, [eventAt('2026-11-12T02:00:00Z')], new Date('2026-11-12T01:00:00Z')),
    );
    const q = `cptyOrg=${org}&cptyLe=${mine.cptyAccount}`;

    expect((await list(q)).total).toBe(2);
    expect((await list(`${q}&exact=true`)).total).toBe(1);
    expect((await list(`${q}&exact=true&provider=P`)).total).toBe(1);
    expect((await list(`${q}&exact=true&provider=OTHER`)).total).toBe(0);
  });

  it('reads fromDate as Sydney midnight when tz is Australia/Sydney', async () => {
    // 2026-11-11T20:00:00Z is 07:00 on the 12th in Sydney (+11:00).
    const e = eventAt('2026-11-11T20:00:00Z');
    const org = uniqueId('HORG');
    await ledgerWith([e], org);

    const sydney = await list(`cptyOrg=${org}&fromDate=2026-11-12&tz=Australia/Sydney`);
    expect(sydney.total).toBe(1);
    const utc = await list(`cptyOrg=${org}&fromDate=2026-11-12&tz=UTC`);
    expect(utc.total).toBe(0);
    const sydneyTo = await list(`cptyOrg=${org}&toDate=2026-11-11&tz=Australia/Sydney`);
    expect(sydneyTo.total).toBe(0);
  });

  it('pages with limit and offset and reports the total', async () => {
    const org = uniqueId('HORG');
    await ledgerWith(
      [
        eventAt('2026-11-10T00:00:00Z'),
        eventAt('2026-11-11T00:00:00Z'),
        eventAt('2026-11-12T00:00:00Z'),
      ],
      org,
    );
    const page = await list(`cptyOrg=${org}&limit=2&offset=2`);
    expect(page.total).toBe(3);
    expect(page.events).toHaveLength(1);
  });

  it('rejects a toDate before the fromDate, a bad day and an unknown tz with 400', async () => {
    await as(t, 'lena')
      .get('/api/v1/history-events?fromDate=2026-11-12&toDate=2026-11-11')
      .expect(400);
    await as(t, 'lena').get('/api/v1/history-events?fromDate=2026-02-31').expect(400);
    await as(t, 'lena').get('/api/v1/history-events?fromDate=12-11-2026').expect(400);
    await as(t, 'lena').get('/api/v1/history-events?tz=Mars/Olympus').expect(400);
  });

  it('shows amounts as strings and the source flag', async () => {
    const e = eventAt('2026-11-12T01:00:00Z', {
      amount: '-1',
      balance: '-0.5',
      eventType: 'Withdraw',
    });
    const org = uniqueId('HORG');
    await ledgerWith([e], org);
    const body = await list(`cptyOrg=${org}`);
    expect(body.events[0]).toMatchObject({ amount: '-1.00', sourceStp: false });
  });

  it('answers 401 without a session', async () => {
    await request(t.server).get('/api/v1/history-events').expect(401);
    await request(t.server)
      .post('/api/v1/history-events/refresh')
      .set('x-requested-with', 'XMLHttpRequest')
      .expect(401);
  });
});

describe('GET /api/v1/history-events/currencies', () => {
  it('lists the distinct currencies, sorted', async () => {
    await ledgerWith([
      eventAt('2026-11-12T01:00:00Z', { currency: 'ZZZ' }),
      eventAt('2026-11-12T02:00:00Z', { currency: 'ZZZ' }),
      eventAt('2026-11-12T03:00:00Z', { currency: 'AAA' }),
    ]);
    const res = await as(t, 'lena').get('/api/v1/history-events/currencies').expect(200);
    const currencies = (res.body as { currencies: string[] }).currencies;
    expect(currencies).toEqual([...currencies].sort());
    expect(new Set(currencies).size).toBe(currencies.length);
    expect(currencies).toEqual(expect.arrayContaining(['AAA', 'ZZZ']));
  });
});

describe('POST /api/v1/history-events/refresh-if-stale and /refresh', () => {
  async function markSynced(minutesAgo: number) {
    const at = new Date(Date.now() - minutesAgo * 60_000);
    await withTx(db, (tx) =>
      recordSyncRun(tx, {
        at,
        trigger: 'NIGHTLY',
        fromDate: '2026-11-09',
        ledgers: 1,
        events: 0,
        inserted: 0,
        failures: 0,
        error: null,
        success: true,
      }),
    );
    return at;
  }

  it('does nothing when the last sync is recent', async () => {
    // Every account has had its history read, or the page would read it now.
    for (const l of await listSyncTargets(db)) {
      await withTx(db, (tx) => recordBackfill(tx, l, { at: new Date(), events: 0 }));
    }
    const at = await markSynced(10);
    const res = await as(t, 'lena').post('/api/v1/history-events/refresh-if-stale').expect(200);
    const body = res.body as { refreshed: boolean; lastRefreshedAt: string };
    expect(body.refreshed).toBe(false);
    expect(new Date(body.lastRefreshedAt).getTime()).toBe(at.getTime());
  });

  it('syncs when the last sync is older than 60 minutes', async () => {
    await markSynced(90);
    const res = await as(t, 'lena').post('/api/v1/history-events/refresh-if-stale').expect(200);
    const body = res.body as { refreshed: boolean; summary: { ledgers: number } };
    expect(body.refreshed).toBe(true);
    expect(body.summary.ledgers).toBeGreaterThanOrEqual(1);
    const list = await as(t, 'lena').get('/api/v1/history-events?limit=1').expect(200);
    expect((list.body as ListBody).lastRefreshedAt).not.toBeNull();
  });

  it('a full update reads every account from the beginning, an ordinary one only those never read', async () => {
    await as(t, 'lena').post('/api/v1/history-events/refresh').expect(200);
    const ordinary = await as(t, 'lena')
      .post('/api/v1/history-events/refresh')
      .send({})
      .expect(200);
    expect((ordinary.body as { summary: { backfilled: number } }).summary.backfilled).toBe(0);

    const full = await as(t, 'lena')
      .post('/api/v1/history-events/refresh')
      .send({ full: true })
      .expect(200);
    const summary = (full.body as { summary: { backfilled: number; ledgers: number } }).summary;
    expect(summary.ledgers).toBeGreaterThanOrEqual(1);
    expect(summary.backfilled).toBe(summary.ledgers);
  });

  it('refuses an unknown field in the refresh body', async () => {
    await as(t, 'lena')
      .post('/api/v1/history-events/refresh')
      .send({ everything: true })
      .expect(400);
    await as(t, 'lena').post('/api/v1/history-events/refresh').send({ full: 'yes' }).expect(400);
  });

  it('refresh always syncs', async () => {
    await markSynced(1);
    const res = await as(t, 'lena').post('/api/v1/history-events/refresh').expect(200);
    expect((res.body as { refreshed: boolean }).refreshed).toBe(true);
  });
});

describe('GET /api/v1/history-events/export', () => {
  it('returns the same filtered rows as CSV, in the chosen zone', async () => {
    const a = eventAt('2026-07-20T05:51:53Z', { notes: '=HYPERLINK("x")' });
    const b = eventAt('2026-07-21T05:51:53Z', { currency: 'USD' });
    const org = uniqueId('HORG');
    await ledgerWith([a, b], org);

    const res = await as(t, 'lena')
      .get(`/api/v1/history-events/export?cptyOrg=${org}&tz=Australia/Sydney`)
      .buffer(true)
      .expect(200);
    expect(res.headers['content-type']).toContain('text/csv');
    expect(res.headers['content-disposition']).toMatch(
      /attachment; filename="history-events-\d{4}-\d{2}-\d{2}\.csv"/,
    );
    const text = res.text.replace(/^\uFEFF/, '');
    const lines = text.split('\r\n').filter((l) => l !== '');
    expect(lines).toHaveLength(3);
    expect(lines[0]).toContain('Created (Australia/Sydney)');
    expect(text).toContain(a.transactionId);
    expect(text).toContain(b.transactionId);
    expect(text).toContain("'=HYPERLINK");
    expect(text).toContain('2026-07-20T15:51:53+10:00');
  });

  it('rejects the same bad filters as the list', async () => {
    await as(t, 'lena')
      .get('/api/v1/history-events/export?fromDate=2026-11-12&toDate=2026-11-11')
      .expect(400);
  });
});
