import { CONSOLE_SOURCE, MANUAL_CHANNEL } from '@stp/shared';
import { MockRooRooExClient, type MockScenario, type RooRooExClient } from '@stp/rooroo-ex-client';
import {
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
import { CreditingService } from './crediting.service';
import { MatchEngineService } from './match-engine.service';
import type { DepositProcessor } from './deposit-processor';
import type { ApprovalsService } from '../iam/approvals/approvals.service';
import { ResolveService } from './resolve.service';
import { StatusService } from './status.service';

/**
 * Crediting against the mock RooRooEx, on a real database: the paths where money can be lost or
 * paid twice. The mock follows the real client's contract, so what is proven here is this
 * service's bookkeeping, not Integral's behaviour.
 */
const db = testDatabase();
const audit = new AuditService();
const status = new StatusService(audit);
const intake = new IntakeService(new RawMessageService(audit), audit, [new ManualAdaptor()]);
const engine = new MatchEngineService(db, status, audit);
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
);

let scenario: MockScenario = 'success';
const config = {
  ...testConfig(),
  roorooEx: { ...testConfig().roorooEx, currencyMap: { AUD: 'AUD' } },
};
const crediting = new CreditingService(
  db,
  new MockRooRooExClient(() => scenario),
  config,
  status,
  audit,
);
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

beforeAll(async () => {
  await requireDevSeed();
  scenario = 'success';
  await creditAll();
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
    };
    const collidingService = new CreditingService(db, colliding, config, status, audit);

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
