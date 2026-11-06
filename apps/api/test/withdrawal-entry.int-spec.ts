import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { ApprovalsService } from '../src/modules/iam/approvals/approvals.service';
import { PolicyService } from '../src/modules/iam/policy/policy.service';
import {
  closeTestDatabase,
  createTestCustomer,
  DEV_ADMIN_ID,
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

type Who = 'lena' | 'mia' | 'viewer';

/** A customer holding USD, and an entry session on them. */
async function open(available = '100', who: Who = 'lena') {
  const c = await createTestCustomer();
  if (!c.ledger) throw new Error('fixture has a ledger');
  t.fake.setBalances(c.ledger, [{ currency: 'USD', balance: available, available }]);
  const res = await as(t, who)
    .post('/api/v1/withdrawals/entry-sessions')
    .send({ customerId: c.customerId })
    .expect(201);
  return { ...c, token: res.body.sessionToken as string };
}

const enter = (
  c: { customerId: string; token: string },
  o: { who?: Who; key?: string; amount?: string; txn?: string; extra?: object } = {},
) =>
  as(t, o.who ?? 'lena')
    .post('/api/v1/withdrawals/manual')
    .set('X-Entry-Session', c.token)
    .set('Idempotency-Key', o.key ?? randomUUID())
    .send({
      customerId: c.customerId,
      transactionId: o.txn ?? uniqueId('wd'),
      currency: 'USD',
      amount: o.amount ?? '10',
      ...o.extra,
    });

const orders = (customerId: string) =>
  db
    .selectFrom('stp.withdrawal_transaction')
    .selectAll()
    .where('customer_id', '=', customerId)
    .execute();

const lockCount = async (customerId: string) => {
  const r = await sql<{ n: string }>`select count(*) as n from stp.withdrawal_entry_lock
     where customer_id = ${customerId}::uuid`.execute(db);
  return Number(r.rows[0]?.n);
};

describe('POST /withdrawals/manual', () => {
  it('stores a PENDING order with the evidence figures and a first history row', async () => {
    const c = await open('100');
    const res = await enter(c, { amount: '25.5' }).expect(201);
    expect(res.body.withdrawal).toMatchObject({
      status: 'PENDING',
      currency: 'USD',
      amount: '25.5',
      customerId: c.customerId,
    });

    const [order] = await orders(c.customerId);
    expect(order).toMatchObject({ status: 'PENDING', entered_by: DEV_OPERATOR_ID });
    expect(Number(order?.rooroo_available)).toBe(100);
    expect(Number(order?.reserved_amount)).toBe(0);
    const history = await sql<{ from_status: string | null; to_status: string }>`
      select from_status, to_status from stp.withdrawal_status_history
       where withdrawal_id = ${order?.withdrawal_id}::uuid`.execute(db);
    expect(history.rows).toEqual([{ from_status: null, to_status: 'PENDING' }]);
  });

  it('refuses more than the withdrawable amount with the three figures, storing nothing', async () => {
    const c = await open('100');
    await insertWithdrawalRow(c.customerId, { status: 'PROCESSING', amount: '30' });
    const res = await enter(c, { amount: '70.000000000000000001' }).expect(422);
    expect(res.body.code).toBe('INSUFFICIENT_AVAILABLE_BALANCE');
    expect(res.body.details).toMatchObject({
      roorooAvailable: '100',
      reserved: '30',
      withdrawable: '70',
    });
    expect(await orders(c.customerId)).toHaveLength(1); // only the fixture's
    expect(await lockCount(c.customerId)).toBe(1); // the lock stays so the operator can correct it
  });

  it('accepts an amount equal to the withdrawable amount', async () => {
    const c = await open('100');
    await insertWithdrawalRow(c.customerId, { status: 'PENDING', amount: '30' });
    await enter(c, { amount: '70' }).expect(201);
  });

  it('ignores any balance the body claims', async () => {
    const c = await open('10');
    const res = await enter(c, {
      amount: '50',
      extra: { available: '9999', rooroAvailable: '9999', withdrawable: '9999' },
    });
    expect([400, 422]).toContain(res.status);
    expect(await orders(c.customerId)).toHaveLength(0);
  });

  it('answers 503 and stores nothing when RooRooEx cannot be read, keeping the lock', async () => {
    const c = await open('100');
    t.fake.failBalances = true;
    try {
      const res = await enter(c).expect(503);
      expect(res.body.code).toBe('BALANCE_UNAVAILABLE');
    } finally {
      t.fake.failBalances = false;
    }
    expect(await orders(c.customerId)).toHaveLength(0);
    expect(await lockCount(c.customerId)).toBe(1);
  });

  it('deletes the lock in the same transaction that stores the order', async () => {
    const c = await open('100');
    await enter(c).expect(201);
    expect(await lockCount(c.customerId)).toBe(0);
  });

  it('answers the same way for a repeated Idempotency-Key, even after the lock is gone', async () => {
    const c = await open('100');
    const key = randomUUID();
    const txn = uniqueId('wd');
    const first = await enter(c, { key, txn }).expect(201);
    const again = await enter(c, { key, txn }).expect(200);
    expect(again.body.withdrawal.withdrawalId).toBe(first.body.withdrawal.withdrawalId);
    expect(await orders(c.customerId)).toHaveLength(1);
  });

  it('refuses a key reused for different contents', async () => {
    const c = await open('100');
    const key = randomUUID();
    await enter(c, { key, amount: '5' }).expect(201);
    const res = await enter(c, { key, amount: '6' }).expect(409);
    expect(res.body.code).toBe('IDEMPOTENCY_KEY_REUSED');
  });

  it('creates exactly one order when the same submit arrives twice at once', async () => {
    const c = await open('100');
    const key = randomUUID();
    const txn = uniqueId('wd');
    const [a, b] = await Promise.all([enter(c, { key, txn }), enter(c, { key, txn })]);
    expect([a.status, b.status].sort()).toEqual([200, 201]);
    expect(a.body.withdrawal.withdrawalId).toBe(b.body.withdrawal.withdrawalId);
    expect(await orders(c.customerId)).toHaveLength(1);
  });

  it("refuses another operator's token with ENTRY_LOCK_LOST", async () => {
    const c = await open('100', 'lena');
    // Mia holds the permission and Lena's token, but the lock is Lena's.
    const res = await enter(c, { who: 'mia' }).expect(409);
    expect(res.body.code).toBe('ENTRY_LOCK_LOST');
    expect(await orders(c.customerId)).toHaveLength(0);
  });

  it("refuses a token that is not the customer's live lock", async () => {
    const c = await open('100');
    const res = await enter({ customerId: c.customerId, token: randomUUID() }).expect(409);
    expect(res.body.code).toBe('ENTRY_LOCK_LOST');
  });

  it('is a 400 without an Idempotency-Key', async () => {
    const c = await open('100');
    await as(t, 'lena')
      .post('/api/v1/withdrawals/manual')
      .set('X-Entry-Session', c.token)
      .send({
        customerId: c.customerId,
        transactionId: uniqueId('wd'),
        currency: 'USD',
        amount: '1',
      })
      .expect(400);
  });

  it('refuses an external id that differs only in case from an earlier order', async () => {
    const c1 = await open('100');
    const c2 = await open('100');
    const txn = uniqueId('Case');
    await enter(c1, { txn }).expect(201);
    const res = await enter(c2, { txn: txn.toLowerCase() }).expect(409);
    expect(res.body.code).toBe('DUPLICATE_TRANSACTION_ID');
  });

  it('refuses an external id a deposit already uses', async () => {
    const c = await open('100');
    const txn = uniqueId('dep');
    await as(t, 'lena')
      .post('/api/v1/deposits/manual')
      .send({
        rail: 'FIAT',
        transactionId: txn,
        amount: '5.00',
        currency: 'AUD',
        occurredAt: '2026-10-08T02:14:00.000Z',
        senderInstitutionCode: '062000',
        senderAccountNumber: '12345678',
      })
      .expect(201);
    const res = await enter(c, { txn: txn.toUpperCase() }).expect(409);
    expect(res.body.code).toBe('DUPLICATE_TRANSACTION_ID');
  });

  it('is refused to a viewer', async () => {
    const c = await open('100');
    await enter(c, { who: 'viewer' }).expect(403);
  });
});

describe('with a second person required', () => {
  const adminActor = { userId: DEV_ADMIN_ID, requestId: 'withdrawal-policy' };

  beforeAll(async () => {
    await t.app.get(PolicyService).setApprovalMode('WITHDRAWAL_ENTRY', 'DUAL_APPROVAL', adminActor);
  });
  afterAll(async () => {
    await t.app.get(PolicyService).setApprovalMode('WITHDRAWAL_ENTRY', 'LOG_ONLY', adminActor);
  });

  it('asks for a reason, then answers 202 and stores no order', async () => {
    const c = await open('100');
    const noReason = await enter(c).expect(400);
    expect(noReason.body.code).toBe('REASON_REQUIRED');

    const res = await enter(c, { extra: { reason: 'customer phoned' } }).expect(202);
    expect(res.body).toMatchObject({ status: 'PENDING', requestId: expect.any(String) });
    expect(await orders(c.customerId)).toHaveLength(0);
  });

  it("stores the order as the maker's when someone else approves, and the pending request reserved funds until then", async () => {
    const c = await open('100');
    const sent = await enter(c, { amount: '60', extra: { reason: 'wire' } }).expect(202);

    // The request holds 60 of the 100 for the next operator.
    const next = await as(t, 'mia')
      .post('/api/v1/withdrawals/entry-sessions')
      .send({ customerId: c.customerId })
      .expect(201);
    expect(next.body.figures[0]).toMatchObject({ reserved: '60', withdrawable: '40' });
    await as(t, 'mia').delete(`/api/v1/withdrawals/entry-sessions/${next.body.sessionToken}`);

    await t.app
      .get(ApprovalsService)
      .approve(sent.body.requestId, 'ok', { userId: DEV_ADMIN_ID, requestId: uniqueId('approve') });
    const [order] = await orders(c.customerId);
    expect(order).toMatchObject({
      status: 'PENDING',
      entered_by: DEV_OPERATOR_ID,
      approved_by: DEV_ADMIN_ID,
      approval_request_id: sent.body.requestId,
    });
  });

  it('answers a repeated key with the same request', async () => {
    const c = await open('100');
    const key = randomUUID();
    const txn = uniqueId('wd');
    const first = await enter(c, { key, txn, extra: { reason: 'r' } }).expect(202);
    const again = await enter(c, { key, txn, extra: { reason: 'r' } }).expect(202);
    expect(again.body.requestId).toBe(first.body.requestId);
  });
});
