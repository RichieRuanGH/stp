import { CONSOLE_SOURCE, MANUAL_CHANNEL } from '@stp/shared';
import type {
  AccountEvent,
  AccountEventsQuery,
  AccountEventsResult,
  CallRecord,
  Ledger,
} from '@stp/rooroo-ex-client';
import { sql } from 'kysely';
import {
  closeTestDatabase,
  createTestCustomer,
  DEV_OPERATOR_ID,
  requireDevSeed,
  senderOf,
  testDatabase,
  uniqueBankAccount,
  uniqueId,
} from '../../../test/db-harness';
import { insertWithdrawalRow } from '../../../test/withdrawal-fixtures';
import { AuditService } from '../../common/audit/audit.service';
import { withTx } from '../../common/db/with-tx';
import { ManualAdaptor } from '../raw/adaptors/manual.adaptor';
import { IntakeService } from '../raw/intake.service';
import { RawMessageService } from '../raw/raw-message.service';
import type { AccountEventsService } from '../account-events/account-events.service';
import type { LedgerBalanceService } from '../stp/ledger-balance.service';
import {
  listSyncTargets,
  readSyncState,
  recordBackfill,
  recordSyncRun,
  upsertEvents,
} from './history-event.repository';
import { HistoryEventSyncService } from './history-event-sync.service';
import { must } from '../../../test/must';

const db = testDatabase();
const audit = new AuditService();
const intake = new IntakeService(new RawMessageService(audit), audit, [new ManualAdaptor()]);

const EVIDENCE: CallRecord = {
  kind: 'QUERY',
  endpoint: '/fxiapi/account/v1/accountEvents',
  request: {},
  response: {},
  httpStatus: 200,
  result: 'SUCCESS',
  error: null,
  calledAt: new Date(),
  durationMs: 1,
};

function eventOf(over: Partial<AccountEvent> = {}): AccountEvent {
  return {
    eventType: 'Deposit',
    transactionId: uniqueId('tx'),
    ticket: null,
    externalTransactionId: uniqueId('ext'),
    notes: null,
    user: 'BrokerUser1',
    createdDate: new Date('2026-11-12T01:02:03Z'),
    amount: '1.5',
    balance: '-1.5',
    currency: 'ETH',
    ...over,
  };
}

/** What Integral answers for each account, with switches for failing. */
class FakeEvents {
  readonly calls: AccountEventsQuery[] = [];
  readonly byAccount = new Map<string, AccountEvent[]>();
  readonly failing = new Set<string>();
  failAll = false;

  async fetch(query: AccountEventsQuery): Promise<AccountEventsResult> {
    this.calls.push(query);
    if (this.failAll || this.failing.has(query.ledger.cptyAccount)) {
      return { ok: false, reason: 'Integral is down' };
    }
    return {
      ok: true,
      events: this.byAccount.get(query.ledger.cptyAccount) ?? [],
      evidence: EVIDENCE,
    };
  }

  callsFor(ledger: Ledger): AccountEventsQuery[] {
    return this.calls.filter((c) => c.ledger.cptyAccount === ledger.cptyAccount);
  }
}

class FakeBalances {
  readonly refreshed: Ledger[][] = [];
  throws = false;
  failures = 0;

  async refreshFor(ledgers: readonly Ledger[]) {
    this.refreshed.push([...ledgers]);
    if (this.throws) throw new Error('balances down');
    return {
      organisations: 1,
      accounts: ledgers.length,
      balances: 0,
      failures: Array.from({ length: this.failures }, () => ({ cptyOrg: 'X', reason: 'down' })),
    };
  }

  askedFor(ledger: Ledger): boolean {
    return this.refreshed.some((batch) => batch.some((l) => l.cptyAccount === ledger.cptyAccount));
  }
}

function makeSync() {
  const events = new FakeEvents();
  const balances = new FakeBalances();
  const sync = new HistoryEventSyncService(
    db,
    events as unknown as AccountEventsService,
    balances as unknown as LedgerBalanceService,
  );
  return { events, balances, sync };
}

async function myCustomer(status: 'ACTIVE' | 'CLOSED' = 'ACTIVE') {
  const customer = await createTestCustomer({
    status,
    ledger: { provider: 'TESTPROV', cptyOrg: 'HISTORG', cptyAccount: uniqueId('le') },
  });
  return customer.ledger as Ledger;
}

/** Marks accounts as having their whole history already, so a sync reads them from a date on. */
async function withHistory(...ledgers: Ledger[]) {
  await withTx(db, async (tx) => {
    for (const l of ledgers) await recordBackfill(tx, l, { at: new Date(), events: 0 });
  });
}

/** Every account there is now has its history (the test database holds many from other suites). */
async function everyoneHasHistory() {
  await withHistory(...(await listSyncTargets(db)));
}

const backfillRow = (ledger: Ledger) =>
  db
    .selectFrom('stp.history_event_backfill')
    .selectAll()
    .where('ledger_cpty_account', '=', ledger.cptyAccount)
    .executeTakeFirst();

async function store(ledger: Ledger, events: AccountEvent[], at = new Date()) {
  return withTx(db, (tx) => upsertEvents(tx, ledger, events, at));
}

async function rowOf(transactionId: string) {
  return db
    .selectFrom('stp.history_event')
    .selectAll()
    .where('transaction_id', '=', transactionId)
    .executeTakeFirstOrThrow();
}

/** A manual deposit whose transaction number is `transactionId`. */
async function depositWithNumber(transactionId: string): Promise<void> {
  const account = uniqueBankAccount();
  const payload = {
    rail: 'FIAT',
    transactionId,
    amount: '10',
    currency: 'AUD',
    occurredAt: '2026-11-12T01:02:03.000Z',
    ...senderOf(account),
  };
  const result = await withTx(db, (tx) =>
    intake.receive(
      tx,
      {
        channelCode: MANUAL_CHANNEL,
        sourceAddress: CONSOLE_SOURCE,
        payloadText: JSON.stringify(payload),
        payload,
        enteredBy: DEV_OPERATOR_ID,
      },
      { userId: DEV_OPERATOR_ID, requestId: uniqueId('op') },
    ),
  );
  if (result.outcome !== 'CONVERTED') throw new Error(`expected CONVERTED, got ${result.outcome}`);
}

beforeAll(requireDevSeed);
afterAll(closeTestDatabase);
beforeEach(async () => {
  await sql`delete from stp.history_event_sync_state`.execute(db);
});

describe('upsertEvents', () => {
  it('inserts new events and reports inserted vs touched', async () => {
    const ledger = await myCustomer();
    const a = eventOf();
    const b = eventOf({ eventType: 'Withdraw', amount: '-1', balance: '-0.5' });
    expect(await store(ledger, [a, b])).toEqual({ inserted: 2, touched: 2 });
    const row = await rowOf(a.transactionId);
    expect(row.ledger_cpty_account).toBe(ledger.cptyAccount);
    expect(row.ledger_cpty_org).toBe('HISTORG');
    expect(row.currency).toBe('ETH');
    expect(row.amount).toBe('1.500000000000000000');
    expect((await rowOf(b.transactionId)).amount).toBe('-1.000000000000000000');
  });

  it('inserts 0 the second time and moves refreshed_at', async () => {
    const ledger = await myCustomer();
    const a = eventOf();
    await store(ledger, [a], new Date('2026-11-12T01:00:00Z'));
    expect(await store(ledger, [a], new Date('2026-11-12T02:00:00Z'))).toEqual({
      inserted: 0,
      touched: 1,
    });
    expect((await rowOf(a.transactionId)).refreshed_at.toISOString()).toBe(
      '2026-11-12T02:00:00.000Z',
    );
  });

  it('counts an id repeated within one answer once', async () => {
    const ledger = await myCustomer();
    const a = eventOf();
    expect(await store(ledger, [a, a])).toEqual({ inserted: 1, touched: 1 });
  });

  it('stores nothing and fails nothing for an empty answer', async () => {
    const ledger = await myCustomer();
    expect(await store(ledger, [])).toEqual({ inserted: 0, touched: 0 });
  });
});

describe('source_stp', () => {
  it("is true when the external id equals a deposit's provider_txn_id", async () => {
    const number = uniqueId('DEP');
    await depositWithNumber(number);
    const e = eventOf({ externalTransactionId: number });
    await store(await myCustomer(), [e]);
    expect((await rowOf(e.transactionId)).source_stp).toBe(true);
  });

  it("is true when it equals a withdrawal's external_transaction_id", async () => {
    const customer = await createTestCustomer();
    const ext = uniqueId('WD');
    await insertWithdrawalRow(customer.customerId, { externalId: ext });
    const e = eventOf({ eventType: 'Withdraw', amount: '-1', externalTransactionId: ext });
    await store(await myCustomer(), [e]);
    expect((await rowOf(e.transactionId)).source_stp).toBe(true);
  });

  it('does not look at the event type', async () => {
    const number = uniqueId('DEP');
    await depositWithNumber(number);
    const e = eventOf({ eventType: 'Withdraw', amount: '-1', externalTransactionId: number });
    await store(await myCustomer(), [e]);
    expect((await rowOf(e.transactionId)).source_stp).toBe(true);
  });

  it('is false when it matches neither, and when it is null', async () => {
    const other = eventOf({ externalTransactionId: uniqueId('nobody') });
    const none = eventOf({ externalTransactionId: null });
    await store(await myCustomer(), [other, none]);
    expect((await rowOf(other.transactionId)).source_stp).toBe(false);
    expect((await rowOf(none.transactionId)).source_stp).toBe(false);
  });

  it('does not match a different letter case', async () => {
    const customer = await createTestCustomer();
    const ext = uniqueId('Wd');
    await insertWithdrawalRow(customer.customerId, { externalId: ext });
    const e = eventOf({ externalTransactionId: ext.toUpperCase() });
    await store(await myCustomer(), [e]);
    expect((await rowOf(e.transactionId)).source_stp).toBe(false);
  });

  it('becomes true on a later read once the transaction exists', async () => {
    const ledger = await myCustomer();
    const customer = await createTestCustomer();
    const ext = uniqueId('LATE');
    const e = eventOf({ externalTransactionId: ext });
    await store(ledger, [e]);
    expect((await rowOf(e.transactionId)).source_stp).toBe(false);
    await insertWithdrawalRow(customer.customerId, { externalId: ext });
    await store(ledger, [e]);
    expect((await rowOf(e.transactionId)).source_stp).toBe(true);
  });
});

describe('listSyncTargets', () => {
  it('skips CLOSED customers and customers without a ledger, and lists each ledger once', async () => {
    const active = await myCustomer();
    const closed = await myCustomer('CLOSED');
    await createTestCustomer({ withoutLedger: true });
    const targets = await listSyncTargets(db);
    const accounts = targets.map((t) => t.cptyAccount);
    expect(accounts.filter((a) => a === active.cptyAccount)).toHaveLength(1);
    expect(accounts).not.toContain(closed.cptyAccount);
    expect(targets.every((t) => t.provider && t.cptyOrg && t.cptyAccount)).toBe(true);
  });
});

describe('HistoryEventSyncService', () => {
  it('asks once per account without a currency, and stores what it gets', async () => {
    const ledger = await myCustomer();
    await withHistory(ledger);
    const { events, sync } = makeSync();
    const e = eventOf();
    events.byAccount.set(ledger.cptyAccount, [e]);
    const summary = await sync.refreshFrom('2026-11-12', 'UPDATE_BUTTON');
    expect(events.callsFor(ledger)).toHaveLength(1);
    expect(events.callsFor(ledger)[0]).toMatchObject({ fromDate: '2026-11-12' });
    expect(must(events.callsFor(ledger)[0]).currency).toBeUndefined();
    expect(summary.inserted).toBeGreaterThanOrEqual(1);
    expect((await rowOf(e.transactionId)).ledger_cpty_account).toBe(ledger.cptyAccount);
  });

  it('one account failing does not stop the others', async () => {
    const bad = await myCustomer();
    const good = await myCustomer();
    const { events, sync } = makeSync();
    events.failing.add(bad.cptyAccount);
    const e = eventOf();
    events.byAccount.set(good.cptyAccount, [e]);
    const summary = await sync.refreshFrom('2026-11-12', 'UPDATE_BUTTON');
    expect(summary.failures.some((f) => f.cptyAccount === bad.cptyAccount)).toBe(true);
    expect((await rowOf(e.transactionId)).transaction_id).toBe(e.transactionId);
  });

  it('refreshes balances only for accounts that got a new event', async () => {
    const withNew = await myCustomer();
    const quiet = await myCustomer();
    const { events, balances, sync } = makeSync();
    events.byAccount.set(withNew.cptyAccount, [eventOf()]);
    await sync.refreshFrom('2026-11-12', 'UPDATE_BUTTON');
    expect(balances.askedFor(withNew)).toBe(true);
    expect(balances.askedFor(quiet)).toBe(false);

    // The same events again are not new: no refresh for them.
    balances.refreshed.length = 0;
    await sync.refreshFrom('2026-11-12', 'UPDATE_BUTTON');
    expect(balances.askedFor(withNew)).toBe(false);
  });

  it('counts a failed balance refresh and does not fail the sync', async () => {
    const ledger = await myCustomer();
    const { events, balances, sync } = makeSync();
    events.byAccount.set(ledger.cptyAccount, [eventOf()]);
    balances.throws = true;
    const summary = await sync.refreshFrom('2026-11-12', 'UPDATE_BUTTON');
    expect(summary.balanceRefresh.failures).toBeGreaterThanOrEqual(1);
    expect(summary.inserted).toBeGreaterThanOrEqual(1);
  });

  it('two concurrent runs make one set of calls', async () => {
    const ledger = await myCustomer();
    const { events, sync } = makeSync();
    const [a, b] = await Promise.all([
      sync.refreshFrom('2026-11-12', 'PAGE_OPEN'),
      sync.refreshFrom('2026-11-12', 'UPDATE_BUTTON'),
    ]);
    expect(a).toBe(b);
    expect(events.callsFor(ledger)).toHaveLength(1);
  });

  it('a caller that needs an earlier start than the running run gets its own run afterwards', async () => {
    const ledger = await myCustomer();
    await withHistory(ledger);
    const { events, sync } = makeSync();
    await Promise.all([
      sync.refreshFrom('2026-11-12', 'PAGE_OPEN'),
      sync.refreshFrom('2026-11-09', 'NIGHTLY'),
    ]);
    expect(events.callsFor(ledger).map((c) => c.fromDate)).toEqual(['2026-11-12', '2026-11-09']);
  });

  it('records the trigger, the date and the counts of a run', async () => {
    await myCustomer();
    const { sync } = makeSync();
    await sync.refreshFrom('2026-11-09', 'NIGHTLY');
    const state = await readSyncState(db);
    expect(state).toMatchObject({
      lastTrigger: 'NIGHTLY',
      lastFromDate: '2026-11-09',
      lastError: null,
    });
    expect(must(state).lastSuccessAt).not.toBeNull();
    expect(must(state).lastLedgers).toBeGreaterThanOrEqual(1);
  });

  it('a run in which every account failed moves last_attempt_at, keeps last_success_at and stores the error', async () => {
    await myCustomer();
    const { events, sync } = makeSync();
    await sync.refreshFrom('2026-11-12', 'UPDATE_BUTTON');
    const first = must(await readSyncState(db));

    events.failAll = true;
    await new Promise((r) => setTimeout(r, 15));
    await sync.refreshFrom('2026-11-12', 'UPDATE_BUTTON');
    const second = must(await readSyncState(db));
    expect(must(second.lastSuccessAt).getTime()).toBe(must(first.lastSuccessAt).getTime());
    expect(second.lastAttemptAt.getTime()).toBeGreaterThan(first.lastAttemptAt.getTime());
    expect(second.lastError).toBe('Integral is down');
    expect(second.lastFailures).toBe(second.lastLedgers);
  });
});

describe('the first full read of an account', () => {
  it('reads everything the first time, from a date on afterwards, and counts it', async () => {
    const ledger = await myCustomer();
    const { events, sync } = makeSync();
    const old = eventOf({ createdDate: new Date('2026-01-05T00:00:00Z') });
    events.byAccount.set(ledger.cptyAccount, [old]);

    const first = await sync.refreshFrom('2026-11-12', 'UPDATE_BUTTON');
    expect(must(events.callsFor(ledger)[0]).fromDate).toBeUndefined();
    expect(first.backfilled).toBeGreaterThanOrEqual(1);
    expect((await rowOf(old.transactionId)).created_date.toISOString()).toBe(
      '2026-01-05T00:00:00.000Z',
    );
    const row = await backfillRow(ledger);
    expect(row).toMatchObject({ events: 1, error: null });
    expect(row?.backfilled_at).not.toBeNull();

    const second = await sync.refreshFrom('2026-11-12', 'UPDATE_BUTTON');
    expect(events.callsFor(ledger).map((c) => c.fromDate)).toEqual([undefined, '2026-11-12']);
    expect(second.backfilled).toBe(0);
  });

  it('a failed full read leaves the error, does not mark the history in, and is tried in full again', async () => {
    const ledger = await myCustomer();
    const { events, sync } = makeSync();
    events.failing.add(ledger.cptyAccount);

    const first = await sync.refreshFrom('2026-11-12', 'UPDATE_BUTTON');
    expect(first.failures.some((f) => f.cptyAccount === ledger.cptyAccount)).toBe(true);
    expect(await backfillRow(ledger)).toMatchObject({
      backfilled_at: null,
      error: 'Integral is down',
    });

    events.failing.delete(ledger.cptyAccount);
    events.byAccount.set(ledger.cptyAccount, [eventOf()]);
    await sync.refreshFrom('2026-11-12', 'UPDATE_BUTTON');
    expect(events.callsFor(ledger).map((c) => c.fromDate)).toEqual([undefined, undefined]);
    expect(await backfillRow(ledger)).toMatchObject({ events: 1, error: null });
  });

  it('one account that cannot be read does not stop the others being read in full', async () => {
    const bad = await myCustomer();
    const good = await myCustomer();
    const { events, sync } = makeSync();
    events.failing.add(bad.cptyAccount);
    events.byAccount.set(good.cptyAccount, [eventOf()]);

    await sync.refreshFrom('2026-11-12', 'UPDATE_BUTTON');

    expect((await backfillRow(good))?.backfilled_at).not.toBeNull();
    expect((await backfillRow(bad))?.backfilled_at).toBeNull();
  });

  it('a full update reads an account that already has its history from the beginning, again', async () => {
    const ledger = await myCustomer();
    await withHistory(ledger);
    const { events, sync } = makeSync();
    events.byAccount.set(ledger.cptyAccount, [eventOf(), eventOf()]);

    const summary = await sync.refreshFrom('2026-11-12', 'UPDATE_BUTTON', { full: true });

    expect(must(events.callsFor(ledger)[0]).fromDate).toBeUndefined();
    expect(summary.backfilled).toBeGreaterThanOrEqual(1);
    expect(await backfillRow(ledger)).toMatchObject({ events: 2, error: null });
  });

  it('a full update that fails for an account leaves its earlier history marked in', async () => {
    const ledger = await myCustomer();
    await withHistory(ledger);
    const { events, sync } = makeSync();
    events.failing.add(ledger.cptyAccount);

    await sync.refreshFrom('2026-11-12', 'UPDATE_BUTTON', { full: true });

    const row = await backfillRow(ledger);
    expect(row?.backfilled_at).not.toBeNull();
    expect(row?.error).toBeNull();
  });

  it('a full update asked for while an ordinary one runs gets its own run afterwards', async () => {
    const ledger = await myCustomer();
    await withHistory(ledger);
    const { events, sync } = makeSync();

    await Promise.all([
      sync.refreshFrom('2026-11-12', 'PAGE_OPEN'),
      sync.refreshFrom('2026-11-12', 'UPDATE_BUTTON', { full: true }),
    ]);

    expect(events.callsFor(ledger).map((c) => c.fromDate)).toEqual(['2026-11-12', undefined]);
  });

  it('an ordinary update shares a full one that is already running', async () => {
    const ledger = await myCustomer();
    await withHistory(ledger);
    const { events, sync } = makeSync();

    await Promise.all([
      sync.refreshFrom('2026-11-12', 'UPDATE_BUTTON', { full: true }),
      sync.refreshFrom('2026-11-12', 'PAGE_OPEN'),
    ]);

    expect(events.callsFor(ledger)).toHaveLength(1);
  });

  it('a success is never undone by a later failed full read', async () => {
    const ledger = await myCustomer();
    await withHistory(ledger);
    await withTx(db, (tx) => recordBackfill(tx, ledger, { at: new Date(), error: 'late failure' }));
    expect((await backfillRow(ledger))?.backfilled_at).not.toBeNull();
  });
});

describe('refreshIfStale', () => {
  // Every account that exists already has its history, unless a test says otherwise.
  beforeEach(everyoneHasHistory);

  const NOW = new Date('2026-11-12T10:00:00Z');
  const minutesAgo = (m: number) => new Date(NOW.getTime() - m * 60_000);

  async function state(over: { success: Date | null; attempt: Date }) {
    await withTx(db, (tx) =>
      recordSyncRun(tx, {
        at: over.attempt,
        trigger: 'NIGHTLY',
        fromDate: '2026-11-09',
        ledgers: 1,
        events: 0,
        inserted: 0,
        failures: over.success ? 0 : 1,
        error: over.success ? null : 'down',
        success: over.success !== null,
      }),
    );
    if (over.success) {
      await sql`update stp.history_event_sync_state set last_success_at = ${over.success}`.execute(
        db,
      );
    }
  }

  it('refreshes when there is no sync-state row', async () => {
    const { sync } = makeSync();
    const r = await sync.refreshIfStale(NOW);
    expect(r.refreshed).toBe(true);
    expect(must(await readSyncState(db)).lastTrigger).toBe('PAGE_OPEN');
    expect(must(await readSyncState(db)).lastFromDate).toBe('2026-11-12');
  });

  it('skips when the last success is 59 minutes old, even with no events at all', async () => {
    await state({ success: minutesAgo(59), attempt: minutesAgo(59) });
    const { events, sync } = makeSync();
    const r = await sync.refreshIfStale(NOW);
    expect(r.refreshed).toBe(false);
    expect(must(r.lastRefreshedAt).getTime()).toBe(minutesAgo(59).getTime());
    expect(events.calls).toHaveLength(0);
  });

  it('refreshes when the last success is 61 minutes old', async () => {
    await state({ success: minutesAgo(61), attempt: minutesAgo(61) });
    const { sync } = makeSync();
    expect((await sync.refreshIfStale(NOW)).refreshed).toBe(true);
  });

  it('does not retry within 5 minutes of a failed run, but does after 6', async () => {
    const { events, sync } = makeSync();
    await state({ success: minutesAgo(120), attempt: minutesAgo(2) });
    expect((await sync.refreshIfStale(NOW)).refreshed).toBe(false);
    expect(events.calls).toHaveLength(0);

    await state({ success: minutesAgo(120), attempt: minutesAgo(6) });
    expect((await sync.refreshIfStale(NOW)).refreshed).toBe(true);
  });

  it('syncs when an account has never had its history read, even though the last success is recent', async () => {
    await state({ success: minutesAgo(10), attempt: minutesAgo(10) });
    await myCustomer();
    const { events, sync } = makeSync();
    const r = await sync.refreshIfStale(NOW);
    expect(r.refreshed).toBe(true);
    expect(events.calls.length).toBeGreaterThanOrEqual(1);
  });

  it('does not keep syncing for an account whose full read failed', async () => {
    const ledger = await myCustomer();
    const { events, sync } = makeSync();
    events.failing.add(ledger.cptyAccount);
    await sync.refreshFrom('2026-11-12', 'UPDATE_BUTTON');
    expect((await backfillRow(ledger))?.error).toBe('Integral is down');

    events.calls.length = 0;
    const later = new Date(Date.now() + 10 * 60_000);
    const r = await sync.refreshIfStale(later);
    expect(r.refreshed).toBe(false);
    expect(events.calls).toHaveLength(0);
  });

  it('refreshes when no run has ever succeeded and the last attempt is old enough', async () => {
    await state({ success: null, attempt: minutesAgo(10) });
    const { sync } = makeSync();
    expect((await sync.refreshIfStale(NOW)).refreshed).toBe(true);
  });
});
