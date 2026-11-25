import { randomUUID } from 'node:crypto';
import { MockRooRooExClient, type AccountEvent, type MockScenario } from '@stp/rooroo-ex-client';
import { sql } from 'kysely';
import { AuditService } from '../src/common/audit/audit.service';
import type { AccountEventsService } from '../src/modules/account-events/account-events.service';
import { TransferEventLookup } from '../src/modules/history-events/transfer-event-lookup.service';
import type { ApprovalsService } from '../src/modules/iam/approvals/approvals.service';
import { CompletionReportService } from '../src/modules/risk-review/completion-report.service';
import { RiskDecisionApplier } from '../src/modules/risk-review/risk-decision.applier';
import { RiskMockVendorJob } from '../src/modules/risk-review/risk-mock-vendor.job';
import { RiskInboxJob } from '../src/modules/risk-review/risk-inbox.job';
import { CreditingService } from '../src/modules/stp/crediting.service';
import type { DepositProcessor } from '../src/modules/stp/deposit-processor';
import type { LedgerBalanceService } from '../src/modules/stp/ledger-balance.service';
import { ResolveService } from '../src/modules/stp/resolve.service';
import { StatusService } from '../src/modules/stp/status.service';
import {
  approveWithdrawalReview,
  closeTestDatabase,
  createTestCustomer,
  DEV_ADMIN_ID,
  DEV_OPERATOR_ID,
  requireDevSeed,
  testConfig,
  testDatabase,
  uniqueId,
} from './db-harness';
import { must } from './must';
import { actor, approve, liveReview, matchedDeposit, risk } from './risk-fixtures';

jest.setTimeout(60_000);

const db = testDatabase();
const audit = new AuditService();
const status = new StatusService(audit);

let scenario: MockScenario = 'success';
const events: AccountEvent[] = [];
const mockClient = new MockRooRooExClient(
  () => scenario,
  () => events,
);
const config = {
  ...testConfig(),
  roorooEx: { ...testConfig().roorooEx, currencyMap: { AUD: 'AUD' } },
};
const crediting = new CreditingService(
  db,
  mockClient,
  config,
  status,
  audit,
  new TransferEventLookup(db, {
    fetch: async () => mockClient.accountEvents(),
  } as unknown as AccountEventsService),
  {
    refreshFor: async () => ({ organisations: 0, accounts: 0, balances: 0, failures: [] }),
  } as unknown as LedgerBalanceService,
  risk,
);
const resolve = new ResolveService(
  db,
  status,
  audit,
  crediting,
  { kick: () => undefined } as unknown as DepositProcessor,
  testConfig(),
  { isRequired: () => Promise.resolve(false) } as unknown as ApprovalsService,
  risk,
);
const reports = new CompletionReportService(db, audit);
/**
 * Writes every missing report. A run takes a hundred at a time, and the test database keeps every
 * deposit any suite ever completed, so one run may not reach the item a test is about.
 */
async function writeAllReports(): Promise<void> {
  for (let i = 0; i < 100; i++) if ((await reports.runOnce()) === 0) return;
}
const inbox = new RiskInboxJob(db, new RiskDecisionApplier(), testConfig(), undefined, reports);

beforeAll(async () => {
  await requireDevSeed();
});

afterAll(async () => {
  await closeTestDatabase();
});

/** A deposit matched, approved by the risk party, and credited on the (mock) RooRooEx. */
async function creditedDeposit(): Promise<string> {
  scenario = 'success';
  const txnId = await matchedDeposit();
  await approve((await liveReview(txnId)).review_id);
  await crediting.runOnce(uniqueId('credit'), { onlyTxnId: txnId });
  expect((await depositStatus(txnId)).status).toBe('DONE');
  return txnId;
}

const depositStatus = async (txnId: string) =>
  must(
    (
      await sql<{ status: string; wc_reason: string | null }>`
      select status, wc_reason from stp.deposit_transaction where txn_id = ${txnId}::uuid`.execute(
        db,
      )
    ).rows[0],
  );

const reportsOfDeposit = (txnId: string) =>
  sql<{
    report_id: string;
    request_no: string;
    rooroo_transaction_id: string | null;
    confirm_source: string;
    ack_state: string;
    report_hash: string;
    direction: string;
  }>`select report_id, request_no, rooroo_transaction_id, confirm_source, ack_state, report_hash, direction
       from risk.completion_report where deposit_txn_id = ${txnId}::uuid`
    .execute(db)
    .then((r) => r.rows);

async function vendorAcks(
  requestNo: string,
  ack: 'CONFIRMED' | 'DISCREPANCY',
  hash: string,
  eventId = uniqueId('evt'),
): Promise<number> {
  const r = await sql<{ inbox_id: string }>`
    insert into risk.completion_ack_inbox (request_no, ack, reason, report_hash, vendor_event_id)
    values (${requestNo}, ${ack}, ${ack === 'DISCREPANCY' ? 'amount differs' : null}, ${hash}, ${eventId})
    returning inbox_id`.execute(db);
  return Number(r.rows[0]?.inbox_id);
}
const ackRow = async (id: number) =>
  must(
    (
      await sql<{ processing_state: string; result: string | null }>`
      select processing_state, result from risk.completion_ack_inbox where inbox_id = ${id}`.execute(
        db,
      )
    ).rows[0],
  );

describe('completion reports for deposits', () => {
  it('writes exactly one report for a DONE deposit with an approved review, however often it runs', async () => {
    const txnId = await creditedDeposit();
    await writeAllReports();
    await writeAllReports();
    const rows = await reportsOfDeposit(txnId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ direction: 'CREDIT', ack_state: 'PENDING' });
    expect(rows[0]?.request_no).toBe((await liveReview(txnId)).request_no);
  });

  it("takes the RooRooEx id and source from the deposit's single MATCHED pairing", async () => {
    const txnId = await creditedDeposit();
    await writeAllReports();
    const expected = await sql<{ rooroo_deposit_id: string; source: string }>`
      select rr.rooroo_deposit_id, rr.source from stp.deposit_match m
        join stp.rooroo_record rr using (rooroo_record_id)
       where m.txn_id = ${txnId}::uuid and m.match_status = 'MATCHED'`.execute(db);
    const report = must((await reportsOfDeposit(txnId))[0]);
    expect(report?.rooroo_transaction_id).toBe(expected.rows[0]?.rooroo_deposit_id);
    expect(report?.confirm_source).toBe(expected.rows[0]?.source);
  });

  it('reports a deposit that an operator confirmed by hand, with that as its source', async () => {
    scenario = 'unknown';
    const txnId = await matchedDeposit();
    await approve((await liveReview(txnId)).review_id);
    await crediting.runOnce(uniqueId('credit'), { onlyTxnId: txnId });
    expect(await depositStatus(txnId)).toEqual({
      status: 'WAITING_CONFIRM',
      wc_reason: 'ROOROO_DEPOSIT_FAILED',
    });
    await writeAllReports();
    expect(await reportsOfDeposit(txnId)).toHaveLength(0); // not DONE: not reported

    await resolve.confirmCredited(txnId, uniqueId('integral-tx'), actor());
    expect((await depositStatus(txnId)).status).toBe('DONE');
    await writeAllReports();
    const rows = await reportsOfDeposit(txnId);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.confirm_source).toBe('MANUAL_QUERY');
  });
});

describe('completion reports for withdrawals', () => {
  it('writes a report with no RooRooEx id for a withdrawal closed by hand without one', async () => {
    const { customerId } = await createTestCustomer();
    const id = randomUUID();
    await sql`
      insert into stp.withdrawal_transaction
        (withdrawal_id, external_transaction_id, idempotency_key, customer_id, ledger_provider,
         ledger_cpty_org, ledger_cpty_account, currency, amount, status, rooroo_available, reserved_amount,
         checked_at, request_body, entered_by, resolved_by, resolved_at, resolution_note)
      select ${id}::uuid, ${uniqueId('wd')}, ${uniqueId('key')}, c.customer_id, c.ledger_provider,
             c.ledger_cpty_org, c.ledger_cpty_account, 'USD', 10, 'DONE', 100, 0, now(),
             '{"a":1}'::jsonb, ${DEV_OPERATOR_ID}::uuid, ${DEV_ADMIN_ID}::uuid, now(), 'checked on Integral'
        from customer.customer c where c.customer_id = ${customerId}::uuid`.execute(db);
    await approveWithdrawalReview(id);
    await writeAllReports();
    const rows = await sql<{
      rooroo_transaction_id: string | null;
      confirm_source: string;
      direction: string;
    }>`
      select rooroo_transaction_id, confirm_source, direction from risk.completion_report
       where withdrawal_id = ${id}::uuid`.execute(db);
    expect(rows.rows).toEqual([
      { rooroo_transaction_id: null, confirm_source: 'MANUAL_RESOLVED', direction: 'DEBIT' },
    ]);
  });
});

describe('acknowledgements', () => {
  it('a wrong report hash is MISMATCH and changes nothing', async () => {
    const txnId = await creditedDeposit();
    await writeAllReports();
    const report = must((await reportsOfDeposit(txnId))[0]);
    const id = await vendorAcks(report.request_no, 'CONFIRMED', '0'.repeat(64));
    await inbox.runOnce();
    expect(await ackRow(id)).toEqual({ processing_state: 'DONE', result: 'MISMATCH' });
    expect((await reportsOfDeposit(txnId))[0]?.ack_state).toBe('PENDING');
  });

  it('CONFIRMED is applied, and a later opposite answer is IGNORED_ALREADY_ACKED', async () => {
    const txnId = await creditedDeposit();
    await writeAllReports();
    const report = must((await reportsOfDeposit(txnId))[0]);
    const first = await vendorAcks(report.request_no, 'CONFIRMED', report.report_hash);
    await inbox.runOnce();
    expect((await ackRow(first)).result).toBe('APPLIED');
    const second = await vendorAcks(report.request_no, 'DISCREPANCY', report.report_hash);
    await inbox.runOnce();
    expect((await ackRow(second)).result).toBe('IGNORED_ALREADY_ACKED');
    expect((await reportsOfDeposit(txnId))[0]?.ack_state).toBe('CONFIRMED');
  });

  it('DISCREPANCY writes an audit event and never changes the deposit', async () => {
    const txnId = await creditedDeposit();
    await writeAllReports();
    const report = must((await reportsOfDeposit(txnId))[0]);
    const id = await vendorAcks(report.request_no, 'DISCREPANCY', report.report_hash);
    await inbox.runOnce();
    expect((await ackRow(id)).result).toBe('APPLIED');
    expect((await reportsOfDeposit(txnId))[0]?.ack_state).toBe('DISCREPANCY');
    expect((await depositStatus(txnId)).status).toBe('DONE');
    const ev = await sql<{ n: string }>`
      select count(*) as n from audit.event_log
       where event_type = 'RISK_ACK_DISCREPANCY' and object_id = ${report.report_id}`.execute(db);
    expect(Number(ev.rows[0]?.n)).toBe(1);
  });

  it('an ack for an unknown request is UNKNOWN_REQUEST', async () => {
    const id = await vendorAcks(uniqueId('nobody'), 'CONFIRMED', 'f'.repeat(64));
    await inbox.runOnce();
    expect(await ackRow(id)).toEqual({ processing_state: 'DONE', result: 'UNKNOWN_REQUEST' });
  });
});

describe('the stand-in risk party confirming reports (development only)', () => {
  const standIn = (s: 'approve' | 'reject' | 'silent' | 'mismatch') =>
    new RiskMockVendorJob(db, { ...testConfig(), riskMode: 'mock', riskMockScenario: s });

  it.each([
    ['approve', 'CONFIRMED'],
    ['reject', 'DISCREPANCY'],
    ['mismatch', 'PENDING'],
    ['silent', 'PENDING'],
  ] as const)('%s leaves the report %s', async (scenario, expected) => {
    const txnId = await creditedDeposit();
    await writeAllReports();
    await standIn(scenario).runOnce();
    await inbox.runOnce();
    expect((await reportsOfDeposit(txnId))[0]?.ack_state).toBe(expected);
    expect((await depositStatus(txnId)).status).toBe('DONE');
  });
});
