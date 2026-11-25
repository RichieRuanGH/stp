import { CONSOLE_SOURCE, MANUAL_CHANNEL } from '@stp/shared';
import {
  MockRooRooExClient,
  type AccountEvent,
  type Ledger,
  type MockScenario,
  type RooRooExClient,
} from '@stp/rooroo-ex-client';
import { sql } from 'kysely';
import {
  approveDepositReview,
  closeTestDatabase,
  createTestCustomer,
  createTestWhitelistEntry,
  DEV_OPERATOR_ID,
  requireDevSeed,
  testConfig,
  testDatabase,
  uniqueBankAccount,
  senderOf,
  entryAccountOf,
  uniqueId,
} from '../../../test/db-harness';
import { AuditService } from '../../common/audit/audit.service';
import { withTx } from '../../common/db/with-tx';
import { ManualAdaptor } from '../raw/adaptors/manual.adaptor';
import { IntakeService } from '../raw/intake.service';
import { RawMessageService } from '../raw/raw-message.service';
import type { AccountEventsService } from '../account-events/account-events.service';
import { TransferEventLookup } from '../history-events/transfer-event-lookup.service';
import { CreditingService } from './crediting.service';
import type { LedgerBalanceService } from './ledger-balance.service';
import { MatchEngineService } from './match-engine.service';
import type { DepositProcessor } from './deposit-processor';
import type { ApprovalsService } from '../iam/approvals/approvals.service';
import { ResolveService } from './resolve.service';
import { StatusService } from './status.service';
import { RiskReviewService } from '../risk-core/risk-review.service';

/**
 * Crediting against the mock RooRooEx, on a real database: the paths where money can be lost or
 * paid twice. The mock follows the real client's contract, so what is proven here is this
 * service's bookkeeping, not Integral's behaviour.
 */
const db = testDatabase();
const audit = new AuditService();
const status = new StatusService(audit);
const intake = new IntakeService(new RawMessageService(audit), audit, [new ManualAdaptor()]);
const risk = new RiskReviewService();
const engine = new MatchEngineService(db, status, audit, risk);
// Only matching and mark-failed are exercised here, so the credit step and the immediate
// processor are not reached; `kick` is the fire-and-forget start of crediting after a match.
const resolve = new ResolveService(
  db,
  status,
  audit,
  undefined as unknown as CreditingService,
  { kick: () => undefined } as unknown as DepositProcessor,
  testConfig(),
  // No approval is asked for in these tests: every kind of change applies at once.
  { isRequired: () => Promise.resolve(false) } as unknown as ApprovalsService,
  risk,
);

let scenario: MockScenario = 'success';
const config = {
  ...testConfig(),
  roorooEx: { ...testConfig().roorooEx, currencyMap: { AUD: 'AUD' } },
};
/** The events that "exist" on Integral, and whether reading them fails. */
let events: AccountEvent[] = [];
let eventsDown = false;
const mockClient = new MockRooRooExClient(
  () => scenario,
  () => events,
);
const accountEvents = {
  fetch: async () =>
    eventsDown ? { ok: false as const, reason: 'Integral is down' } : mockClient.accountEvents(),
} as unknown as AccountEventsService;
const lookup = new TransferEventLookup(db, accountEvents);
/** The accounts whose balances were refreshed after a credit was found through the events. */
const refreshedLedgers: Ledger[] = [];
const ledgerBalances = {
  refreshFor: async (ledgers: readonly Ledger[]) => {
    refreshedLedgers.push(...ledgers);
    return { organisations: 0, accounts: 0, balances: 0, failures: [] };
  },
} as unknown as LedgerBalanceService;
const crediting = new CreditingService(db, mockClient, config, status, audit, lookup, ledgerBalances, risk);
const operator = () => ({ userId: DEV_OPERATOR_ID, requestId: uniqueId('op') });

/**
 * Runs crediting until `txnId` has left PROCESSING, or nothing is left to do.
 *
 * The test database keeps every deposit any suite ever matched, and matched means "waiting to be
 * credited", so the queue is long and a run takes ten of them at a time. Stopping when OUR
 * deposit is settled keeps the test independent of how long that queue has grown.
 */
async function creditAll(txnId?: string): Promise<void> {
  for (let i = 0; i < 2000; i++) {
    if (txnId && (await depositOf(txnId)).status !== 'PROCESSING') return;
    const s = await crediting.runOnce(uniqueId('credit'));
    if (s.claimed + s.refused + s.stuck === 0) return;
  }
}

/** A deposit matched to a customer with a ledger: PROCESSING, ready to be credited. */
async function matchedDeposit(label: string): Promise<string> {
  const account = uniqueBankAccount();
  const customer = await createTestCustomer({
    ledger: { provider: 'TESTPROV', cptyOrg: 'ROOROO', cptyAccount: uniqueId('le') },
  });
  await createTestWhitelistEntry({
    customerId: customer.customerId,
    entryType: 'FIAT_ACCOUNT',
    currency: 'AUD',
    ...entryAccountOf(account),
  });
  const payload = {
    rail: 'FIAT',
    transactionId: uniqueId(label),
    amount: '250.50',
    currency: 'AUD',
    occurredAt: '2026-10-08T01:02:03.000Z',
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
      operator(),
    ),
  );
  if (result.outcome !== 'CONVERTED') throw new Error(`expected CONVERTED, got ${result.outcome}`);
  for (let i = 0; i < 50; i++) {
    if ((await engine.runOnce(uniqueId('match'), { batchSize: 200 })).claimed === 0) break;
  }
  // These tests are about what happens after the risk gate: the risk party has approved it.
  await approveDepositReview(result.txnId);
  return result.txnId;
}

const depositOf = (txnId: string) =>
  db
    .selectFrom('stp.deposit_transaction')
    .select(['status', 'wc_reason'])
    .where('txn_id', '=', txnId)
    .executeTakeFirstOrThrow();
const creditCalls = (txnId: string) =>
  db
    .selectFrom('stp.rooroo_call_log')
    .select(['call_type', 'result'])
    .where('txn_id', '=', txnId)
    .orderBy('call_id')
    .execute();

const noteOf = async (txnId: string) =>
  (
    await sql<{ note: string | null }>`
      select note from stp.status_history
       where txn_id = ${txnId} and to_status = 'WAITING_CONFIRM' order by history_id desc limit 1`.execute(db)
  ).rows[0]?.note ?? null;

/** The deposit's transaction number (Integral's external id) and its customer's account. */
async function identityOf(txnId: string): Promise<{ external: string; ledger: Ledger }> {
  const row = await db
    .selectFrom('stp.deposit_transaction as d')
    .innerJoin('customer.customer as c', 'c.customer_id', 'd.customer_id')
    .select(['d.provider_txn_id', 'c.ledger_provider', 'c.ledger_cpty_org', 'c.ledger_cpty_account'])
    .where('d.txn_id', '=', txnId)
    .executeTakeFirstOrThrow();
  return {
    external: row.provider_txn_id,
    ledger: {
      provider: row.ledger_provider as string,
      cptyOrg: row.ledger_cpty_org as string,
      cptyAccount: row.ledger_cpty_account as string,
    },
  };
}

/** The event Integral would hold for the matched deposit `matchedDeposit` makes (AUD 250.50). */
function eventFor(external: string, over: Partial<AccountEvent> = {}): AccountEvent {
  return {
    eventType: 'Deposit',
    transactionId: uniqueId('integral-tx'),
    ticket: null,
    externalTransactionId: external,
    notes: null,
    user: 'BrokerUser1',
    createdDate: new Date('2026-11-12T01:02:03Z'),
    amount: '250.5',
    balance: '-250.5',
    currency: 'AUD',
    ...over,
  };
}

beforeAll(async () => {
  await requireDevSeed();
  scenario = 'success';
  events = [];
  eventsDown = false;
  await creditAll();
});
beforeEach(() => {
  events = [];
  eventsDown = false;
  refreshedLedgers.length = 0;
});
afterAll(closeTestDatabase);

describe('CreditingService', () => {
  it('credits a matched deposit and closes it as DONE, with the record that proves it', async () => {
    scenario = 'success';
    const txnId = await matchedDeposit('cr-ok');
    await creditAll(txnId);

    expect(await depositOf(txnId)).toEqual({ status: 'DONE', wc_reason: null });
    // One call: Integral confirms a credit in its answer to the credit itself.
    expect(await creditCalls(txnId)).toEqual([{ call_type: 'CREATE_DEPOSIT', result: 'SUCCESS' }]);

    // The record that proves it is that very answer, and keeps Integral's own transaction id.
    const record = await db
      .selectFrom('stp.deposit_match as m')
      .innerJoin('stp.rooroo_record as r', 'r.rooroo_record_id', 'm.rooroo_record_id')
      .innerJoin('stp.rooroo_call_log as c', 'c.call_id', 'r.call_id')
      .select(['r.source', 'r.confirm_ref', 'c.call_type', 'm.match_status'])
      .where('m.txn_id', '=', txnId)
      .executeTakeFirstOrThrow();
    expect(record).toMatchObject({
      source: 'TRANSFER_RESPONSE',
      call_type: 'CREATE_DEPOSIT',
      match_status: 'MATCHED',
    });
    // The key is Integral's transactionId; there is no separate confirm to name.
    expect(record.confirm_ref).toBeNull();

    // The balance Integral reported is now the local one for that ledger.
    const balance = await db
      .selectFrom('stp.ledger_balance as b')
      .innerJoin('stp.rooroo_record as r', 'r.rooroo_record_id', 'b.source_record_id')
      .innerJoin('stp.deposit_match as m', 'm.rooroo_record_id', 'r.rooroo_record_id')
      .select(['b.balance', 'b.available', 'r.rooroo_deposit_id'])
      .where('m.txn_id', '=', txnId)
      .executeTakeFirstOrThrow();
    expect(Number(balance.balance)).toBe(100);
    expect(Number(balance.available)).toBe(100);
    expect(balance.rooroo_deposit_id).toMatch(/^\d+$/);
  });

  it("freezes the customer's account once a deposit has been credited to it", async () => {
    // Money that moved against one account must not silently follow a correction to another.
    scenario = 'success';
    const txnId = await matchedDeposit('cr-frozen');
    await creditAll(txnId);
    expect((await depositOf(txnId)).status).toBe('DONE');

    const { customer_id: customerId } = await db
      .selectFrom('stp.deposit_transaction')
      .select('customer_id')
      .where('txn_id', '=', txnId)
      .executeTakeFirstOrThrow();
    if (!customerId) throw new Error('a credited deposit has a customer');

    await expect(
      db
        .updateTable('customer.customer')
        .set({ ledger_cpty_account: uniqueId('too-late') })
        .where('customer_id', '=', customerId)
        .execute(),
    ).rejects.toMatchObject({ constraint: 'customer_ledger_in_use' });
  });

  it('does not compare the currency Integral booked: an accepted credit is Done', async () => {
    // Integral echoes no amount, and the currency it reports is not checked against anything
    // (the mismatch reason was dropped 2026-10-15). The answer is stored; the status is its.
    scenario = 'mismatch';
    const txnId = await matchedDeposit('cr-mismatch');
    await creditAll(txnId);

    expect(await depositOf(txnId)).toEqual({ status: 'DONE', wc_reason: null });
  });

  it('keeps a refused credit retryable: nothing moved, so a re-match may send it again', async () => {
    scenario = 'reject';
    const txnId = await matchedDeposit('cr-reject');
    await creditAll(txnId);
    expect(await depositOf(txnId)).toEqual({
      status: 'WAITING_CONFIRM',
      wc_reason: 'ROOROO_DEPOSIT_FAILED',
    });
    expect(await creditCalls(txnId)).toEqual([{ call_type: 'CREATE_DEPOSIT', result: 'FATAL' }]);

    scenario = 'success';
    await resolve.rematch(txnId, operator());
    await creditAll(txnId);
    expect(await depositOf(txnId)).toEqual({ status: 'DONE', wc_reason: null });
  });

  it('hands an unknown outcome to an operator, and never sends it again', async () => {
    // A re-match puts it back in PROCESSING; crediting must refuse it rather than send twice.
    scenario = 'unknown';
    const txnId = await matchedDeposit('cr-unknown');
    await creditAll(txnId);
    expect(await depositOf(txnId)).toEqual({
      status: 'WAITING_CONFIRM',
      wc_reason: 'ROOROO_DEPOSIT_FAILED',
    });

    scenario = 'success';
    await resolve.rematch(txnId, operator());
    await creditAll(txnId);

    expect(await depositOf(txnId)).toEqual({
      status: 'WAITING_CONFIRM',
      wc_reason: 'ROOROO_DEPOSIT_FAILED',
    });
    expect((await creditCalls(txnId)).filter((c) => c.call_type === 'CREATE_DEPOSIT')).toHaveLength(
      1,
    );
  });

  it('refuses to mark a credited deposit failed', async () => {
    // Credited but unconfirmed — what the UAT account does today. FAILED would record, for good,
    // that nobody was credited.
    scenario = 'unconfirmed';
    const txnId = await matchedDeposit('cr-unconfirmed');
    await creditAll(txnId);
    expect(await depositOf(txnId)).toEqual({
      status: 'WAITING_CONFIRM',
      wc_reason: 'ROOROO_DEPOSIT_FAILED',
    });

    await expect(
      resolve.markFailed(txnId, 'operator thinks it failed', operator()),
    ).rejects.toMatchObject({
      code: 'CREDITED_CANNOT_FAIL',
    });
  });

  describe('an unknown outcome is checked against Integral\'s events', () => {
    const creates = async (txnId: string) =>
      (await creditCalls(txnId)).filter((c) => c.call_type === 'CREATE_DEPOSIT');

    it('is booked as DONE from the event when it exists and agrees', async () => {
      scenario = 'unknown';
      const txnId = await matchedDeposit('cr-event-found');
      const { external, ledger } = await identityOf(txnId);
      const event = eventFor(external);
      events = [event];

      await creditAll(txnId);

      expect(await depositOf(txnId)).toEqual({ status: 'DONE', wc_reason: null });
      expect(await creditCalls(txnId)).toEqual([
        { call_type: 'CREATE_DEPOSIT', result: 'RETRYABLE' },
        { call_type: 'QUERY_DEPOSIT', result: 'SUCCESS' },
      ]);
      const record = await db
        .selectFrom('stp.rooroo_record')
        .select(['rooroo_deposit_id', 'source', 'currency', 'amount'])
        .where('rooroo_deposit_id', '=', event.transactionId)
        .executeTakeFirstOrThrow();
      expect(record).toMatchObject({ source: 'EVENT_QUERY', currency: 'AUD' });
      // The event's balance is the broker's side, so nothing is written to ledger_balance from it;
      // the account's balances are refreshed from Integral instead.
      expect(
        await db
          .selectFrom('stp.ledger_balance')
          .select('currency')
          .where('ledger_cpty_account', '=', ledger.cptyAccount)
          .execute(),
      ).toEqual([]);
      expect(refreshedLedgers.map((l) => l.cptyAccount)).toContain(ledger.cptyAccount);
      expect(await creates(txnId)).toHaveLength(1);
    });

    it('goes to Waiting Confirm, unsent, when no event carries the external id', async () => {
      scenario = 'unknown';
      const txnId = await matchedDeposit('cr-event-absent');
      const { external } = await identityOf(txnId);
      events = [eventFor('somebody-elses')];

      await creditAll(txnId);

      expect(await depositOf(txnId)).toEqual({
        status: 'WAITING_CONFIRM',
        wc_reason: 'ROOROO_DEPOSIT_FAILED',
      });
      expect(await noteOf(txnId)).toContain(`none carries externalTransactionId ${external}`);
      expect(await creates(txnId)).toHaveLength(1);
      expect(refreshedLedgers).toEqual([]);
    });

    it('stays in Waiting Confirm when the event differs in amount, and says so', async () => {
      scenario = 'unknown';
      const txnId = await matchedDeposit('cr-event-amount');
      const { external } = await identityOf(txnId);
      events = [eventFor(external, { amount: '250.6' })];

      await creditAll(txnId);

      expect(await depositOf(txnId)).toEqual({
        status: 'WAITING_CONFIRM',
        wc_reason: 'ROOROO_DEPOSIT_FAILED',
      });
      expect(await noteOf(txnId)).toMatch(/amount is 250\.6/);
      expect(await creates(txnId)).toHaveLength(1);
    });

    it('stays in Waiting Confirm when the event is in another currency or is a Withdraw', async () => {
      scenario = 'unknown';
      const a = await matchedDeposit('cr-event-ccy');
      const b = await matchedDeposit('cr-event-type');
      events = [
        eventFor((await identityOf(a)).external, { currency: 'USD' }),
        eventFor((await identityOf(b)).external, { eventType: 'Withdraw', amount: '-250.5' }),
      ];

      await creditAll(a);
      await creditAll(b);

      for (const txnId of [a, b]) {
        expect(await depositOf(txnId)).toEqual({
          status: 'WAITING_CONFIRM',
          wc_reason: 'ROOROO_DEPOSIT_FAILED',
        });
      }
      expect(await noteOf(a)).toMatch(/currency is USD/);
      expect(await noteOf(b)).toMatch(/Withdraw/);
    });

    it('stays in Waiting Confirm when the events cannot be read, and says so', async () => {
      scenario = 'unknown';
      const txnId = await matchedDeposit('cr-event-down');
      eventsDown = true;

      await creditAll(txnId);

      expect(await depositOf(txnId)).toEqual({
        status: 'WAITING_CONFIRM',
        wc_reason: 'ROOROO_DEPOSIT_FAILED',
      });
      expect(await noteOf(txnId)).toContain('could not be read to check');
      expect(await creates(txnId)).toHaveLength(1);
    });

    it('is also checked when an operator re-matches it and the sweep finds it unknown', async () => {
      scenario = 'unknown';
      const txnId = await matchedDeposit('cr-event-sweep');
      const { external } = await identityOf(txnId);
      await creditAll(txnId);
      expect((await depositOf(txnId)).status).toBe('WAITING_CONFIRM');

      // Integral now shows it (the answer was only slow to arrive); a re-match sends it back to
      // PROCESSING and the sweep looks it up instead of just parking it again.
      scenario = 'success';
      events = [eventFor(external)];
      await resolve.rematch(txnId, operator());
      await creditAll(txnId);

      expect(await depositOf(txnId)).toEqual({ status: 'DONE', wc_reason: null });
      expect((await creates(txnId))).toHaveLength(1);
      expect((await creditCalls(txnId)).map((c) => c.call_type)).toContain('QUERY_DEPOSIT');
    });
  });

  it('keeps the proof of a credit even when recording it afterwards is refused', async () => {
    /**
     * The credit has happened on Integral by the time the `rooroo_record` is written, and the
     * database can still refuse that row. Everything in one transaction would roll back the call
     * log with it, leaving money moved and no trace here. The call log is committed first, so the
     * deposit is found as already credited and handed to an operator.
     *
     * Forced by a client that gives two deposits the SAME Integral transactionId, which
     * `rooroo_record.rooroo_deposit_id` (UNIQUE) refuses the second time.
     */
    scenario = 'success';
    const inner = new MockRooRooExClient(() => scenario);
    const sameId = uniqueId('colliding-txn');
    const colliding: RooRooExClient = {
      deposit: async (req, hooks) => {
        const r = await inner.deposit(req, hooks);
        return r.outcome === 'CONFIRMED'
          ? { ...r, confirmed: { ...r.confirmed, eventId: sameId } }
          : r;
      },
      withdraw: (req, hooks) => inner.withdraw(req, hooks),
      newExternalTransactionId: () => inner.newExternalTransactionId(),
      accountBalances: () => inner.accountBalances(),
      customerOrgs: () => inner.customerOrgs(),
      accountEvents: () => inner.accountEvents(),
    };
    const collidingService = new CreditingService(
      db,
      colliding,
      config,
      status,
      audit,
      lookup,
      ledgerBalances,
      risk,
    );

    const first = await matchedDeposit('cr-collide-1');
    await collidingService.runOnce(uniqueId('credit'));
    const second = await matchedDeposit('cr-collide-2');
    await collidingService.runOnce(uniqueId('credit'));

    // The first of the two may have been settled by an earlier run or by the other; what matters
    // is the one whose record was refused.
    const refused = (await depositOf(second)).status === 'PROCESSING' ? second : first;
    expect((await creditCalls(refused)).map((c) => c.result)).toContain('SUCCESS');
    expect((await depositOf(refused)).status).toBe('PROCESSING');

    // The next run finds it as already credited and does not credit it again.
    await collidingService.runOnce(uniqueId('credit'));
    expect(await depositOf(refused)).toEqual({
      status: 'WAITING_CONFIRM',
      wc_reason: 'ROOROO_DEPOSIT_FAILED',
    });
    expect(
      (await creditCalls(refused)).filter((c) => c.call_type === 'CREATE_DEPOSIT'),
    ).toHaveLength(1);
  });
});
