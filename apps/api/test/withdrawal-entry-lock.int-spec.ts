import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { AuditService } from '../src/common/audit/audit.service';
import { ApiError } from '../src/common/db/pg-errors';
import {
  deleteLockByToken,
  lockRowForSubmit,
  takeOverLock,
} from '../src/modules/withdrawals/entry-lock.repository';
import { EntryLockService } from '../src/modules/withdrawals/entry-lock.service';
import {
  closeTestDatabase,
  createTestCustomer,
  DEV_ADMIN_ID,
  DEV_OPERATOR_ID,
  requireDevSeed,
  testDatabase,
} from './db-harness';

jest.setTimeout(60_000);

const db = testDatabase();
const service = new EntryLockService(db, new AuditService());
const lena = { userId: DEV_OPERATOR_ID, requestId: 'lock-test-lena' };
const mia = { userId: DEV_ADMIN_ID, requestId: 'lock-test-mia' };

beforeAll(requireDevSeed);
afterAll(closeTestDatabase);

const expire = (customerId: string) =>
  sql`update stp.withdrawal_entry_lock
         set expires_at = now() - interval '1 second', renewed_at = now() - interval '3 minutes'
       where customer_id = ${customerId}::uuid`.execute(db);

const auditCount = async (type: string, customerId: string) => {
  const r = await sql<{ n: string }>`
    select count(*) as n from audit.event_log
     where event_type = ${type} and object_id = ${customerId}`.execute(db);
  return Number(r.rows[0]?.n ?? 0);
};

describe('the entry lock', () => {
  it("grants the lock to the first caller and refuses the second with the holder's name", async () => {
    const { customerId } = await createTestCustomer();
    const lease = await service.acquire(customerId, lena);
    expect(lease.heldBy).toBe(DEV_OPERATOR_ID);

    const refused = await service.acquire(customerId, mia).catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(ApiError);
    expect(refused).toMatchObject({ status: 409, code: 'CUSTOMER_LOCKED' });
    expect((refused as ApiError).details).toMatchObject({
      heldByName: expect.stringContaining('Lena'),
    });
  });

  it('lets different customers be locked at once', async () => {
    const a = await createTestCustomer();
    const b = await createTestCustomer();
    await service.acquire(a.customerId, lena);
    await expect(service.acquire(b.customerId, mia)).resolves.toBeDefined();
  });

  it('overwrites an expired lease', async () => {
    const { customerId } = await createTestCustomer();
    await service.acquire(customerId, lena);
    await expire(customerId);
    const lease = await service.acquire(customerId, mia);
    expect(lease.heldBy).toBe(DEV_ADMIN_ID);
  });

  it('extends the lease on renewal and refuses to pass the hard cap', async () => {
    const { customerId } = await createTestCustomer();
    const lease = await service.acquire(customerId, lena);
    const renewed = await service.renew(lease.sessionToken);
    expect(renewed.expiresAt.getTime()).toBeGreaterThanOrEqual(lease.expiresAt.getTime());
    expect(renewed.expiresAt.getTime()).toBeLessThanOrEqual(renewed.hardExpiresAt.getTime());

    await sql`update stp.withdrawal_entry_lock
                 set acquired_at = now() - interval '11 minutes',
                     hard_expires_at = now() - interval '1 minute',
                     expires_at = now() - interval '1 minute'
               where customer_id = ${customerId}::uuid`.execute(db);
    await expect(service.renew(lease.sessionToken)).rejects.toMatchObject({
      code: 'ENTRY_LOCK_LOST',
    });
  });

  it('answers ENTRY_LOCK_LOST when renewing an unknown token', async () => {
    await expect(service.renew(randomUUID())).rejects.toMatchObject({
      status: 409,
      code: 'ENTRY_LOCK_LOST',
    });
  });

  it('replaces the holder in one step on takeover, and the old token can no longer renew', async () => {
    const { customerId } = await createTestCustomer();
    const first = await service.acquire(customerId, lena);
    const taken = await service.takeOver(customerId, mia);
    expect(taken.heldBy).toBe(DEV_ADMIN_ID);
    expect(taken.sessionToken).not.toBe(first.sessionToken);
    await expect(service.renew(first.sessionToken)).rejects.toMatchObject({
      code: 'ENTRY_LOCK_LOST',
    });
    await expect(service.acquire(customerId, lena)).rejects.toMatchObject({
      code: 'CUSTOMER_LOCKED',
    });
  });

  it('behaves like acquire when takeover finds no lock, and writes no takeover event', async () => {
    const { customerId } = await createTestCustomer();
    const lease = await service.takeOver(customerId, lena);
    expect(lease.heldBy).toBe(DEV_OPERATOR_ID);
    expect(await auditCount('WITHDRAWAL_LOCK_TAKEN_OVER', customerId)).toBe(0);
  });

  it('writes an audit event for a takeover and for an unlock', async () => {
    const { customerId } = await createTestCustomer();
    await service.acquire(customerId, lena);
    await service.takeOver(customerId, mia);
    expect(await auditCount('WITHDRAWAL_LOCK_TAKEN_OVER', customerId)).toBe(1);
    await service.unlock(customerId, lena);
    expect(await auditCount('WITHDRAWAL_LOCK_UNLOCKED', customerId)).toBe(1);
  });

  it('lets anyone acquire after an unlock, and unlocking a free customer is harmless', async () => {
    const { customerId } = await createTestCustomer();
    await service.acquire(customerId, lena);
    await service.unlock(customerId, mia);
    await expect(service.acquire(customerId, mia)).resolves.toBeDefined();
    const free = await createTestCustomer();
    await expect(service.unlock(free.customerId, mia)).resolves.toBeUndefined();
    expect(await auditCount('WITHDRAWAL_LOCK_UNLOCKED', free.customerId)).toBe(0);
  });

  it('gives exactly one of two simultaneous acquirers the lock', async () => {
    const { customerId } = await createTestCustomer();
    const results = await Promise.allSettled([
      service.acquire(customerId, lena),
      service.acquire(customerId, mia),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const lost = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(lost.reason).toMatchObject({ code: 'CUSTOMER_LOCKED' });
  });

  it("lists active locks, leaving out expired ones and the caller's own session", async () => {
    const mine = await createTestCustomer();
    const theirs = await createTestCustomer();
    const stale = await createTestCustomer();
    const own = await service.acquire(mine.customerId, lena);
    await service.acquire(theirs.customerId, mia);
    await service.acquire(stale.customerId, mia);
    await expire(stale.customerId);

    const ids = (await service.listActive(own.sessionToken)).map((l) => l.customerId);
    expect(ids).toContain(theirs.customerId);
    expect(ids).not.toContain(mine.customerId);
    expect(ids).not.toContain(stale.customerId);
  });
});

describe('the lock against a submit that is in flight', () => {
  it('lets a submit that holds the row finish first; the takeover then starts fresh', async () => {
    const { customerId } = await createTestCustomer();
    const first = await service.acquire(customerId, lena);

    let takeover!: Promise<Awaited<ReturnType<typeof takeOverLock>>>;
    await db.transaction().execute(async (tx) => {
      const row = await lockRowForSubmit(tx, first.sessionToken, customerId);
      expect(row).not.toBeNull();
      // The takeover has to wait for this row. Start it, give it time to block, then finish the
      // submit. It is awaited only after this transaction commits, or the two would deadlock.
      takeover = db.transaction().execute((tx2) => takeOverLock(tx2, customerId, DEV_ADMIN_ID));
      await new Promise((r) => setTimeout(r, 300));
      await deleteLockByToken(tx, first.sessionToken);
    });
    const taken = await takeover;
    expect(taken.previous).toBeNull();
    expect(taken.lease.heldBy).toBe(DEV_ADMIN_ID);
  });

  it('makes a submit that comes after a takeover fail to find its lock', async () => {
    const { customerId } = await createTestCustomer();
    const first = await service.acquire(customerId, lena);
    await db.transaction().execute((tx) => takeOverLock(tx, customerId, DEV_ADMIN_ID));
    const row = await db
      .transaction()
      .execute((tx) => lockRowForSubmit(tx, first.sessionToken, customerId));
    expect(row).toBeNull();
  });
});
