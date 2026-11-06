import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { reservedByCurrency } from '../src/modules/withdrawals/reserved.repository';
import { WithdrawalSenderService } from '../src/modules/withdrawals/withdrawal-sender.service';
import { closeTestDatabase, createTestCustomer, testDatabase, uniqueId } from './db-harness';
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

const resolve = (id: string, body: object, who: 'lena' | 'mia' | 'viewer' = 'lena') =>
  as(t, who).post(`/api/v1/withdrawals/${id}/resolve`).send(body);

const row = (id: string) =>
  db
    .selectFrom('stp.withdrawal_transaction')
    .selectAll()
    .where('withdrawal_id', '=', id)
    .executeTakeFirstOrThrow();

describe('GET /withdrawals', () => {
  it('lists newest first with paging and a status filter', async () => {
    const { customerId } = await createTestCustomer();
    const oldest = await insertWithdrawalRow(customerId, { createdAgo: '3 hours' });
    const middle = await insertWithdrawalRow(customerId, {
      createdAgo: '2 hours',
      status: 'FAILED',
    });
    const newest = await insertWithdrawalRow(customerId, { createdAgo: '1 hour' });

    const all = await as(t, 'lena').get(`/api/v1/withdrawals?customerId=${customerId}`).expect(200);
    expect(all.body.total).toBe(3);
    expect(all.body.rows.map((r: { withdrawalId: string }) => r.withdrawalId)).toEqual([
      newest,
      middle,
      oldest,
    ]);

    const page = await as(t, 'lena')
      .get(`/api/v1/withdrawals?customerId=${customerId}&limit=2&offset=2`)
      .expect(200);
    expect(page.body.rows.map((r: { withdrawalId: string }) => r.withdrawalId)).toEqual([oldest]);

    const failed = await as(t, 'lena')
      .get(`/api/v1/withdrawals?customerId=${customerId}&status=FAILED`)
      .expect(200);
    expect(failed.body.total).toBe(1);
    expect(failed.body.rows[0].withdrawalId).toBe(middle);
  });

  it('treats a percent sign in the search as a character, not a wildcard', async () => {
    const { customerId } = await createTestCustomer();
    await insertWithdrawalRow(customerId);
    const res = await as(t, 'lena')
      .get(`/api/v1/withdrawals?customerId=${customerId}&search=%25`)
      .expect(200);
    expect(res.body.total).toBe(0);
  });

  it('can be read by any signed-in role', async () => {
    await as(t, 'viewer').get('/api/v1/withdrawals').expect(200);
  });
});

describe('GET /withdrawals/:id', () => {
  it('returns the history and the call summaries, without request or response bodies', async () => {
    const { customerId } = await createTestCustomer();
    const id = await insertWithdrawalRow(customerId);
    await t.app.get(WithdrawalSenderService).runOnce(randomUUID(), { onlyWithdrawalId: id });

    const res = await as(t, 'viewer').get(`/api/v1/withdrawals/${id}`).expect(200);
    expect(res.body.withdrawal).toMatchObject({ withdrawalId: id, status: 'DONE' });
    expect(res.body.history.map((h: { toStatus: string }) => h.toStatus)).toEqual([
      'PROCESSING',
      'DONE',
    ]);
    expect(res.body.calls).toHaveLength(1);
    expect(res.body.calls[0]).toMatchObject({ attemptNo: 1, result: 'SUCCESS' });
    expect(JSON.stringify(res.body.calls)).not.toMatch(/request|response|body/i);
  });

  it('is 404 for an id that does not exist', async () => {
    await as(t, 'lena').get(`/api/v1/withdrawals/${randomUUID()}`).expect(404);
  });
});

describe('POST /withdrawals/:id/resolve', () => {
  it('turns NEEDS_REVIEW into DONE when it was debited, recording who, when and why', async () => {
    const { customerId } = await createTestCustomer();
    const id = await insertWithdrawalRow(customerId, { status: 'NEEDS_REVIEW' });
    const res = await resolve(id, {
      outcome: 'DEBITED',
      note: 'Integral shows ticket 123',
      roorooTransactionId: 'int-123',
    }).expect(200);
    expect(res.body).toMatchObject({ status: 'DONE', resolutionNote: 'Integral shows ticket 123' });

    const o = await row(id);
    expect(o).toMatchObject({
      status: 'DONE',
      failure_reason: null,
      rooroo_transaction_id: 'int-123',
    });
    expect(o.resolved_by).not.toBeNull();
    const h = await sql<{ to_status: string; reason: string | null }>`
      select to_status, reason from stp.withdrawal_status_history
       where withdrawal_id = ${id}::uuid and from_status = 'NEEDS_REVIEW'`.execute(db);
    expect(h.rows).toEqual([{ to_status: 'DONE', reason: 'Integral shows ticket 123' }]);
    const e = await sql<{ n: string }>`select count(*) as n from audit.event_log
       where event_type = 'WITHDRAWAL_RESOLVED' and object_id = ${id}`.execute(db);
    expect(Number(e.rows[0]?.n)).toBe(1);
  });

  it('turns NEEDS_REVIEW into FAILED when it was not debited', async () => {
    const { customerId } = await createTestCustomer();
    const id = await insertWithdrawalRow(customerId, { status: 'NEEDS_REVIEW' });
    await resolve(id, { outcome: 'NOT_DEBITED', note: 'No such ticket on Integral' }).expect(200);
    const o = await row(id);
    expect(o.status).toBe('FAILED');
    expect(o.failure_reason).toMatch(/not debited/i);
  });

  it('refuses a note under five characters', async () => {
    const { customerId } = await createTestCustomer();
    const id = await insertWithdrawalRow(customerId, { status: 'NEEDS_REVIEW' });
    const res = await resolve(id, { outcome: 'DEBITED', note: 'ok' }).expect(422);
    expect(res.body.code).toBe('NOTE_TOO_SHORT');
    expect((await row(id)).status).toBe('NEEDS_REVIEW');
  });

  it('refuses an order that is not waiting for review', async () => {
    const { customerId } = await createTestCustomer();
    const id = await insertWithdrawalRow(customerId, { status: 'PENDING' });
    await resolve(id, { outcome: 'DEBITED', note: 'checked it' }).expect(409);
  });

  it('lets only one of two simultaneous resolves win', async () => {
    const { customerId } = await createTestCustomer();
    const id = await insertWithdrawalRow(customerId, { status: 'NEEDS_REVIEW' });
    const [a, b] = await Promise.all([
      resolve(id, { outcome: 'DEBITED', note: 'first look', roorooTransactionId: 'a' }),
      resolve(id, { outcome: 'NOT_DEBITED', note: 'second look' }, 'mia'),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    const loser = a.status === 409 ? a : b;
    expect(loser.body.code).toBe('ALREADY_RESOLVED');
  });

  it('never calls RooRooEx', async () => {
    const { customerId } = await createTestCustomer();
    const id = await insertWithdrawalRow(customerId, { status: 'NEEDS_REVIEW' });
    const before = t.fake.withdrawals.length;
    const balanceCalls = t.fake.balanceCalls;
    await resolve(id, { outcome: 'DEBITED', note: 'verified on Integral' }).expect(200);
    expect(t.fake.withdrawals.length).toBe(before);
    expect(t.fake.balanceCalls).toBe(balanceCalls);
  });

  it('keeps reserving until it is resolved, and stops after', async () => {
    const { customerId } = await createTestCustomer();
    const id = await insertWithdrawalRow(customerId, { status: 'NEEDS_REVIEW', amount: '40' });
    expect((await reservedByCurrency(db, customerId)).get('USD')).toBe('40');
    await resolve(id, { outcome: 'NOT_DEBITED', note: 'confirmed absent' }).expect(200);
    expect((await reservedByCurrency(db, customerId)).get('USD')).toBeUndefined();
  });

  it('is refused to someone without WITHDRAWAL_RESOLVE', async () => {
    const { customerId } = await createTestCustomer();
    const id = await insertWithdrawalRow(customerId, { status: 'NEEDS_REVIEW' });
    await resolve(id, { outcome: 'DEBITED', note: 'no right' }, 'viewer').expect(403);
  });

  it('is 404 for an unknown withdrawal', async () => {
    await resolve(randomUUID(), { outcome: 'DEBITED', note: uniqueId('nope') }).expect(404);
  });
});
