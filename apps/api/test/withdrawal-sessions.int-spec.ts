import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { ApprovalsService } from '../src/modules/iam/approvals/approvals.service';
import { reservedByCurrency } from '../src/modules/withdrawals/reserved.repository';
import {
  closeTestDatabase,
  createTestCustomer,
  DEV_OPERATOR_ID,
  testDatabase,
  uniqueId,
} from './db-harness';
import { as, bootApp, insertWithdrawalRow, type TestApp } from './withdrawal-fixtures';

jest.setTimeout(120_000);

const db = testDatabase();
let t: TestApp;

beforeAll(async () => {
  t = await bootApp();
});
afterAll(async () => {
  await t.close();
  await closeTestDatabase();
});

/** A customer whose RooRooEx account holds the given balances. */
async function customerWith(balances: { currency: string; balance: string; available: string }[]) {
  const c = await createTestCustomer();
  if (!c.ledger) throw new Error('fixture has a ledger');
  t.fake.setBalances(c.ledger, balances);
  return c;
}

const start = (who: 'lena' | 'mia' | 'viewer', customerId: string, takeOver?: boolean) =>
  as(t, who)
    .post('/api/v1/withdrawals/entry-sessions')
    .send({ customerId, ...(takeOver === undefined ? {} : { takeOver }) });

describe('reserved amounts', () => {
  it('counts PENDING, PROCESSING and NEEDS_REVIEW withdrawals of that customer and currency only', async () => {
    const { customerId } = await createTestCustomer();
    const other = await createTestCustomer();
    await insertWithdrawalRow(customerId, { status: 'PENDING', amount: '5' });
    await insertWithdrawalRow(customerId, { status: 'PROCESSING', amount: '3.5' });
    await insertWithdrawalRow(customerId, { status: 'NEEDS_REVIEW', amount: '2' });
    await insertWithdrawalRow(customerId, { status: 'PENDING', amount: '7', currency: 'EUR' });
    await insertWithdrawalRow(other.customerId, { status: 'PENDING', amount: '50' });

    const reserved = await reservedByCurrency(db, customerId);
    expect(reserved.get('USD')).toBe('10.5');
    expect(reserved.get('EUR')).toBe('7');
  });

  it('ignores DONE and FAILED', async () => {
    const { customerId } = await createTestCustomer();
    await insertWithdrawalRow(customerId, { status: 'DONE', amount: '100' });
    await insertWithdrawalRow(customerId, { status: 'FAILED', amount: '100' });
    expect((await reservedByCurrency(db, customerId)).size).toBe(0);
  });

  it('counts a pending approval request, and frees it when the request is cancelled', async () => {
    const { customerId } = await createTestCustomer();
    const approvals = t.app.get(ApprovalsService);
    const actor = { userId: DEV_OPERATOR_ID, requestId: uniqueId('reserve') };
    const requestId = await approvals.submitNow(actor, {
      type: 'WITHDRAWAL_ENTRY',
      reason: 'test',
      proposed: {
        event_id: randomUUID(),
        payload: { customerId, transactionId: uniqueId('w'), currency: 'USD', amount: '4.25' },
      },
    });
    expect((await reservedByCurrency(db, customerId)).get('USD')).toBe('4.25');

    await approvals.cancel(requestId, actor);
    expect((await reservedByCurrency(db, customerId)).get('USD')).toBeUndefined();
  });
});

describe('POST /withdrawals/entry-sessions', () => {
  it('shows withdrawable = RooRooEx available - reserved, per currency', async () => {
    const c = await customerWith([{ currency: 'USD', balance: '120', available: '100' }]);
    await insertWithdrawalRow(c.customerId, { status: 'PROCESSING', amount: '30' });

    const res = await start('lena', c.customerId).expect(201);
    expect(res.body.sessionToken).toEqual(expect.any(String));
    expect(res.body.figures).toEqual([
      expect.objectContaining({
        currency: 'USD',
        roorooBalance: '120',
        roorooAvailable: '100',
        reserved: '30',
        withdrawable: '70',
      }),
    ]);
  });

  it('does not list a currency the customer does not hold', async () => {
    const c = await customerWith([{ currency: 'USD', balance: '1', available: '1' }]);
    await insertWithdrawalRow(c.customerId, { status: 'PENDING', amount: '1', currency: 'EUR' });
    const res = await start('lena', c.customerId).expect(201);
    expect(res.body.figures.map((f: { currency: string }) => f.currency)).toEqual(['USD']);
  });

  it('answers 503 BALANCE_UNAVAILABLE when RooRooEx cannot be read, and leaves no lock', async () => {
    const c = await customerWith([{ currency: 'USD', balance: '1', available: '1' }]);
    t.fake.failBalances = true;
    try {
      const res = await start('lena', c.customerId).expect(503);
      expect(res.body.code).toBe('BALANCE_UNAVAILABLE');
    } finally {
      t.fake.failBalances = false;
    }
    // Nobody holds it: another operator can start at once.
    await start('mia', c.customerId).expect(201);
  });

  it("gives a second operator 409 CUSTOMER_LOCKED with the first one's name", async () => {
    const c = await customerWith([{ currency: 'USD', balance: '5', available: '5' }]);
    await start('lena', c.customerId).expect(201);
    const res = await start('mia', c.customerId).expect(409);
    expect(res.body.code).toBe('CUSTOMER_LOCKED');
    expect(res.body.details.heldByName).toContain('Lena');
  });

  it('replaces the lock on takeOver and reads what is reserved after the swap', async () => {
    const c = await customerWith([{ currency: 'USD', balance: '100', available: '100' }]);
    const first = await start('lena', c.customerId).expect(201);
    // Lena saves a withdrawal meanwhile; Mia takes over and must see it reserved.
    await insertWithdrawalRow(c.customerId, { status: 'PENDING', amount: '40' });

    const taken = await start('mia', c.customerId, true).expect(201);
    expect(taken.body.figures[0]).toMatchObject({ reserved: '40', withdrawable: '60' });
    await as(t, 'lena')
      .post(`/api/v1/withdrawals/entry-sessions/${first.body.sessionToken}/renew`)
      .expect(409);
  });

  it('keeps the lock when only a refresh fails', async () => {
    const c = await customerWith([{ currency: 'USD', balance: '5', available: '5' }]);
    const s = await start('lena', c.customerId).expect(201);
    t.fake.failBalances = true;
    try {
      await as(t, 'lena')
        .post(`/api/v1/withdrawals/entry-sessions/${s.body.sessionToken}/refresh`)
        .expect(503);
    } finally {
      t.fake.failBalances = false;
    }
    await as(t, 'lena')
      .post(`/api/v1/withdrawals/entry-sessions/${s.body.sessionToken}/renew`)
      .expect(200);
  });

  it('refuses a customer who is not ACTIVE or has no RooRooEx account', async () => {
    const suspended = await createTestCustomer({ status: 'SUSPENDED' });
    const none = await createTestCustomer({ withoutLedger: true });
    await start('lena', suspended.customerId).expect(422);
    await start('lena', none.customerId).expect(422);
  });

  it('is refused to someone without WITHDRAWAL_ENTRY', async () => {
    const c = await customerWith([{ currency: 'USD', balance: '1', available: '1' }]);
    await start('viewer', c.customerId).expect(403);
  });
});

describe('ending a session and listing locks', () => {
  it('releases the lock on DELETE, so the next operator can start', async () => {
    const c = await customerWith([{ currency: 'USD', balance: '1', available: '1' }]);
    const s = await start('lena', c.customerId).expect(201);
    await as(t, 'lena')
      .delete(`/api/v1/withdrawals/entry-sessions/${s.body.sessionToken}`)
      .expect(204);
    await start('mia', c.customerId).expect(201);
  });

  it("lists other people's locks and leaves out the caller's own session", async () => {
    const mine = await customerWith([{ currency: 'USD', balance: '1', available: '1' }]);
    const theirs = await customerWith([{ currency: 'USD', balance: '1', available: '1' }]);
    const own = await start('lena', mine.customerId).expect(201);
    await start('mia', theirs.customerId).expect(201);

    const res = await as(t, 'lena')
      .get(`/api/v1/withdrawals/entry-locks?exceptSession=${own.body.sessionToken}`)
      .expect(200);
    const ids = res.body.locks.map((l: { customerId: string }) => l.customerId);
    expect(ids).toContain(theirs.customerId);
    expect(ids).not.toContain(mine.customerId);
  });

  it('unlocks a customer on DELETE /entry-locks/:customerId, whoever held it', async () => {
    const c = await customerWith([{ currency: 'USD', balance: '1', available: '1' }]);
    await start('lena', c.customerId).expect(201);
    await as(t, 'mia').delete(`/api/v1/withdrawals/entry-locks/${c.customerId}`).expect(204);
    await start('mia', c.customerId).expect(201);
    const events = await sql<{ n: string }>`
      select count(*) as n from audit.event_log
       where event_type = 'WITHDRAWAL_LOCK_UNLOCKED' and object_id = ${c.customerId}`.execute(db);
    expect(Number(events.rows[0]?.n)).toBe(1);
  });
});
