import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { WithdrawalSenderService } from '../src/modules/withdrawals/withdrawal-sender.service';
import { closeTestDatabase, createTestCustomer, testDatabase, uniqueId } from './db-harness';
import type { AccountEvent } from '@stp/rooroo-ex-client';
import { bootApp, insertWithdrawalRow, type TestApp } from './withdrawal-fixtures';
import { must } from './must';

jest.setTimeout(120_000);

const db = testDatabase();
let t: TestApp;
let sender: WithdrawalSenderService;

beforeAll(async () => {
  t = await bootApp();
  sender = t.app.get(WithdrawalSenderService);
});
afterAll(async () => {
  await t.close();
  await closeTestDatabase();
});

/** A PENDING order for a fresh customer, and what to look up afterwards. */
async function pending(
  o: {
    amount?: string;
    createdAgo?: string;
    status?: 'PENDING' | 'PROCESSING';
    updatedAgo?: string;
  } = {},
) {
  const c = await createTestCustomer();
  const externalId = uniqueId('wd');
  const id = await insertWithdrawalRow(c.customerId, { externalId, ...o });
  return { ...c, id, externalId };
}

const order = async (id: string) =>
  db
    .selectFrom('stp.withdrawal_transaction')
    .selectAll()
    .where('withdrawal_id', '=', id)
    .executeTakeFirstOrThrow();

const calls = (id: string) =>
  db.selectFrom('stp.withdrawal_rooroo_call').selectAll().where('withdrawal_id', '=', id).execute();

const history = async (id: string) =>
  (
    await sql<{ to_status: string }>`select to_status from stp.withdrawal_status_history
      where withdrawal_id = ${id}::uuid order by history_id`.execute(db)
  ).rows.map((r) => r.to_status);

const events = async (id: string) =>
  (
    await sql<{ event_type: string }>`select event_type from audit.event_log
      where object_id = ${id} order by event_id`.execute(db)
  ).rows.map((r) => r.event_type);

const sendNow = (id: string) => sender.runOnce(randomUUID(), { onlyWithdrawalId: id });
const sentFor = (externalId: string) =>
  t.fake.withdrawals.filter((w) => w.externalTransactionId === externalId);

beforeEach(() => {
  t.fake.scenario = 'success';
  t.fake.events = [];
});

describe('sending a withdrawal', () => {
  it('marks a confirmed debit DONE with the id and balances Integral gave, and records the call', async () => {
    const w = await pending({ amount: '12.5' });
    await sendNow(w.id);

    const o = await order(w.id);
    expect(o.status).toBe('DONE');
    expect(o.rooroo_transaction_id).toEqual(expect.any(String));
    expect(Number(o.balance_after)).toBe(100);
    expect(o.attempt_count).toBe(1);
    expect(await calls(w.id)).toHaveLength(1);
    expect(sentFor(w.externalId)).toHaveLength(1);
    expect(sentFor(w.externalId)[0]).toMatchObject({ currency: 'USD', amount: '12.5' });

    const ledger = w.ledger;
    if (!ledger) throw new Error('fixture has a ledger');
    const bal = await sql<{ source: string; source_record_id: string | null }>`
      select source, source_record_id from stp.ledger_balance
       where ledger_cpty_account = ${ledger.cptyAccount} and currency = 'USD'`.execute(db);
    expect(bal.rows[0]).toEqual({ source: 'WITHDRAWAL', source_record_id: null });
  });

  it('writes a history row and an audit event for each step', async () => {
    const w = await pending();
    await sendNow(w.id);
    expect(await history(w.id)).toEqual(['PROCESSING', 'DONE']);
    expect(await events(w.id)).toEqual(
      expect.arrayContaining(['WITHDRAWAL_ROOROO_CALLED', 'WITHDRAWAL_DONE']),
    );
  });

  it('turns a debit booked in another currency into NEEDS_REVIEW, never DONE', async () => {
    t.fake.scenario = 'mismatch';
    const w = await pending();
    await sendNow(w.id);
    const o = await order(w.id);
    expect(o.status).toBe('NEEDS_REVIEW');
    expect(o.failure_reason).toMatch(/booked it in/);
  });

  it('turns a refusal into FAILED and says nothing was debited', async () => {
    t.fake.scenario = 'reject';
    const w = await pending();
    await sendNow(w.id);
    const o = await order(w.id);
    expect(o.status).toBe('FAILED');
    expect(o.failure_reason).toMatch(/not debited/);
    expect(o.rooroo_transaction_id).toBeNull();
  });

  it('turns a transfer that was never sent into FAILED', async () => {
    t.fake.scenario = 'not-sent';
    const w = await pending();
    await sendNow(w.id);
    const o = await order(w.id);
    expect(o.status).toBe('FAILED');
    expect(o.failure_reason).toMatch(/not debited/);
  });

  it.each(['unknown', 'unconfirmed'] as const)(
    'holds a %s outcome for review and never sends it again',
    async (scenario) => {
      t.fake.scenario = scenario;
      const w = await pending();
      await sendNow(w.id);
      expect((await order(w.id)).status).toBe('NEEDS_REVIEW');

      t.fake.scenario = 'success';
      await sendNow(w.id);
      await sender.runOnce(randomUUID());
      expect(sentFor(w.externalId)).toHaveLength(1);
      expect((await order(w.id)).status).toBe('NEEDS_REVIEW');
    },
  );

  it('sends once when two runs claim the same order at the same time', async () => {
    const w = await pending();
    await Promise.all([sendNow(w.id), sendNow(w.id)]);
    expect(sentFor(w.externalId)).toHaveLength(1);
    expect((await order(w.id)).status).toBe('DONE');
  });

  it('keeps the password and the one-time code out of the call log', async () => {
    const w = await pending();
    await sendNow(w.id);
    const [call] = await calls(w.id);
    const text = JSON.stringify(call?.request_body);
    expect(text).not.toMatch(/pword|otp/i);
  });
});

describe('the sweeper', () => {
  it('sends an order that was left PENDING for over a minute, and leaves a fresh one alone', async () => {
    const stale = await pending({ createdAgo: '3 minutes' });
    const fresh = await pending();
    // The test database keeps every earlier test's PENDING orders, oldest first and ten at a time;
    // run until this one's turn comes.
    for (let i = 0; i < 100 && (await order(stale.id)).status === 'PENDING'; i += 1) {
      await sender.runOnce(randomUUID());
    }
    expect((await order(stale.id)).status).toBe('DONE');
    expect((await order(fresh.id)).status).toBe('PENDING');
  });

  it('moves an order stuck PROCESSING past the lease to NEEDS_REVIEW and does not resend it', async () => {
    const w = await pending({
      status: 'PROCESSING',
      updatedAgo: '20 minutes',
      createdAgo: '25 minutes',
    });
    await sender.runOnce(randomUUID());
    const o = await order(w.id);
    expect(o.status).toBe('NEEDS_REVIEW');
    expect(o.failure_reason).toMatch(/never finished|no result/i);
    expect(sentFor(w.externalId)).toHaveLength(0);
  });

  it('leaves an order that has only just been claimed alone', async () => {
    const w = await pending({
      status: 'PROCESSING',
      updatedAgo: '1 minute',
      createdAgo: '2 minutes',
    });
    await sender.runOnce(randomUUID());
    expect((await order(w.id)).status).toBe('PROCESSING');
  });

  describe("an unknown outcome is checked against Integral's events", () => {
    /** The event Integral would hold for a pending order from `pending()` (USD 10, a Withdraw). */
    const eventFor = (externalId: string, over: Partial<AccountEvent> = {}): AccountEvent => ({
      eventType: 'Withdraw',
      transactionId: uniqueId('integral-tx'),
      ticket: null,
      externalTransactionId: externalId,
      notes: null,
      user: 'BrokerUser1',
      createdDate: new Date('2026-11-12T01:02:03Z'),
      amount: '-10',
      balance: '-90',
      currency: 'USD',
      ...over,
    });

    it('is DONE when the event exists and agrees, and writes no ledger_balance row from it', async () => {
      t.fake.scenario = 'unknown';
      const w = await pending();
      const event = eventFor(w.externalId);
      t.fake.events = [event];
      const askedBefore = t.fake.balanceCalls;

      await sendNow(w.id);

      const o = await order(w.id);
      expect(o.status).toBe('DONE');
      expect(o.rooroo_transaction_id).toBe(event.transactionId);
      expect(o.balance_after).toBeNull();
      expect(sentFor(w.externalId)).toHaveLength(1);
      expect(
        await db
          .selectFrom('stp.ledger_balance')
          .select('currency')
          .where('ledger_cpty_account', '=', must(w.ledger).cptyAccount)
          .execute(),
      ).toEqual([]);
      // Instead the account's balances are read from Integral.
      expect(t.fake.balanceCalls).toBeGreaterThan(askedBefore);
      expect(await history(w.id)).toEqual(['PROCESSING', 'DONE']);
    });

    it('is NEEDS_REVIEW and is not sent again when no event carries the id', async () => {
      t.fake.scenario = 'unknown';
      const w = await pending();
      t.fake.events = [eventFor('somebody-elses')];

      await sendNow(w.id);

      const o = await order(w.id);
      expect(o.status).toBe('NEEDS_REVIEW');
      expect(o.failure_reason).toMatch(/none carries externalTransactionId/);
      expect(sentFor(w.externalId)).toHaveLength(1);
      await sender.runOnce(randomUUID());
      expect(sentFor(w.externalId)).toHaveLength(1);
    });

    it('is NEEDS_REVIEW when the event has the wrong sign', async () => {
      t.fake.scenario = 'unknown';
      const w = await pending();
      t.fake.events = [eventFor(w.externalId, { amount: '10' })];

      await sendNow(w.id);

      const o = await order(w.id);
      expect(o.status).toBe('NEEDS_REVIEW');
      expect(o.failure_reason).toMatch(/amount is 10/);
    });

    it('checks a swept stuck order the same way', async () => {
      const found = await pending({ status: 'PROCESSING', updatedAgo: '20 minutes', createdAgo: '25 minutes' });
      const absent = await pending({ status: 'PROCESSING', updatedAgo: '20 minutes', createdAgo: '25 minutes' });
      const event = eventFor(found.externalId);
      t.fake.events = [event];

      await sender.runOnce(randomUUID());

      expect(await order(found.id)).toMatchObject({
        status: 'DONE',
        rooroo_transaction_id: event.transactionId,
      });
      // The fake answers every account with the same events, so the other order's id is simply
      // not among them.
      const stuck = await order(absent.id);
      expect(stuck.status).toBe('NEEDS_REVIEW');
      expect(stuck.failure_reason).toMatch(/never finished/);
      expect(stuck.failure_reason).toMatch(/none carries externalTransactionId/);
      expect(sentFor(found.externalId)).toHaveLength(0);
      expect(sentFor(absent.externalId)).toHaveLength(0);
    });
  });
});
