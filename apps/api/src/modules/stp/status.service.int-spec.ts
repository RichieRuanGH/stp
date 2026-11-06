import { CONSOLE_SOURCE, MANUAL_CHANNEL } from '@stp/shared';
import {
  closeTestDatabase,
  DEV_OPERATOR_ID,
  requireDevSeed,
  testDatabase,
  uniqueId,
} from '../../../test/db-harness';
import { AuditService } from '../../common/audit/audit.service';
import { SYSTEM_USER_ID } from '../../common/db/db';
import { ApiError } from '../../common/db/pg-errors';
import { withTx } from '../../common/db/with-tx';
import { ManualAdaptor } from '../raw/adaptors/manual.adaptor';
import { IntakeService } from '../raw/intake.service';
import { RawMessageService } from '../raw/raw-message.service';
import { StatusService } from './status.service';

const db = testDatabase();
const audit = new AuditService();
const intake = new IntakeService(new RawMessageService(audit), audit, [new ManualAdaptor()]);
const status = new StatusService(audit);

beforeAll(requireDevSeed);
afterAll(closeTestDatabase);

/** A deposit in NEW, through the real intake path. */
async function newDeposit(label: string): Promise<string> {
  const payload = {
    rail: 'FIAT',
    transactionId: uniqueId(label),
    amount: '250.50',
    currency: 'AUD',
    occurredAt: '2026-10-08T01:02:03.000Z',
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
      { userId: DEV_OPERATOR_ID, requestId: uniqueId(`req-${label}`) },
    ),
  );
  if (result.outcome !== 'CONVERTED') throw new Error(`expected CONVERTED, got ${result.outcome}`);
  return result.txnId;
}

const depositRow = (txnId: string) =>
  db
    .selectFrom('stp.deposit_transaction')
    .select(['status', 'wc_reason', 'claimed_at', 'next_retry_at', 'row_version'])
    .where('txn_id', '=', txnId)
    .executeTakeFirstOrThrow();

const historyOf = (txnId: string) =>
  db
    .selectFrom('stp.status_history')
    .select(['from_status', 'to_status', 'wc_reason', 'changed_by', 'note'])
    .where('txn_id', '=', txnId)
    .orderBy('history_id')
    .execute();

const actor = { userId: SYSTEM_USER_ID, requestId: 'status-test' };

describe('StatusService.transition', () => {
  it('moves a deposit from NEW to PROCESSING and stamps the claim', async () => {
    // `ck_txn_claimed`: (status = 'PROCESSING') = (claimed_at IS NOT NULL). The two are one
    // fact, so the service owns both rather than letting a caller set one of them.
    const txnId = await newDeposit('st-claim');
    await withTx(db, (tx) =>
      status.transition(tx, { txnId, from: 'NEW', to: 'PROCESSING', actor }),
    );

    const row = await depositRow(txnId);
    expect(row.status).toBe('PROCESSING');
    expect(row.claimed_at).not.toBeNull();
    // `guard_final` increments row_version on every update, which is the optimistic lock.
    expect(row.row_version).toBe(1);
  });

  it('writes one history row per transition, in order', async () => {
    const txnId = await newDeposit('st-history');
    await withTx(db, (tx) =>
      status.transition(tx, { txnId, from: 'NEW', to: 'PROCESSING', actor }),
    );
    await withTx(db, (tx) =>
      status.transition(tx, {
        txnId,
        from: 'PROCESSING',
        to: 'WAITING_CONFIRM',
        reason: 'NO_CUSTOMER_MATCH',
        actor,
      }),
    );

    expect(await historyOf(txnId)).toEqual([
      // Written by the intake service when the deposit was created.
      {
        from_status: null,
        to_status: 'NEW',
        wc_reason: null,
        changed_by: DEV_OPERATOR_ID,
        note: null,
      },
      {
        from_status: 'NEW',
        to_status: 'PROCESSING',
        wc_reason: null,
        changed_by: SYSTEM_USER_ID,
        note: null,
      },
      {
        from_status: 'PROCESSING',
        to_status: 'WAITING_CONFIRM',
        wc_reason: 'NO_CUSTOMER_MATCH',
        changed_by: SYSTEM_USER_ID,
        note: null,
      },
    ]);
  });

  it('records an audit event for every transition', async () => {
    const requestId = uniqueId('st-audit');
    const txnId = await newDeposit('st-audit-dep');
    await withTx(db, (tx) =>
      status.transition(tx, {
        txnId,
        from: 'NEW',
        to: 'PROCESSING',
        actor: { userId: SYSTEM_USER_ID, requestId },
      }),
    );

    const events = await db
      .selectFrom('audit.event_log')
      .select(['event_type', 'object_table', 'object_id', 'after_data'])
      .where('request_id', '=', requestId)
      .execute();
    expect(events).toHaveLength(1);
    expect(events[0]?.event_type).toBe('DEPOSIT_STATUS_SET');
    expect(events[0]?.object_table).toBe('stp.deposit_transaction');
    expect(events[0]?.object_id).toBe(txnId);
    expect(events[0]?.after_data).toMatchObject({ status: 'PROCESSING' });
  });

  it('requires a reason for WAITING_CONFIRM and clears the claim', async () => {
    // `ck_txn_wc_reason`: (status = 'WAITING_CONFIRM') = (wc_reason IS NOT NULL).
    const txnId = await newDeposit('st-wc');
    await withTx(db, (tx) =>
      status.transition(tx, { txnId, from: 'NEW', to: 'PROCESSING', actor }),
    );
    await withTx(db, (tx) =>
      status.transition(tx, {
        txnId,
        from: 'PROCESSING',
        to: 'WAITING_CONFIRM',
        reason: 'MULTIPLE_CUSTOMERS',
        actor,
      }),
    );

    const row = await depositRow(txnId);
    expect(row.wc_reason).toBe('MULTIPLE_CUSTOMERS');
    // A deposit waiting for an operator is not claimed by the engine any more, and
    // `ck_txn_claimed` would refuse the row otherwise.
    expect(row.claimed_at).toBeNull();
    expect(row.next_retry_at).toBeNull();
  });

  it('refuses WAITING_CONFIRM with no reason, before the database has to', async () => {
    const txnId = await newDeposit('st-wc-noreason');
    await withTx(db, (tx) =>
      status.transition(tx, { txnId, from: 'NEW', to: 'PROCESSING', actor }),
    );

    const error = await withTx(db, (tx) =>
      status.transition(tx, { txnId, from: 'PROCESSING', to: 'WAITING_CONFIRM', actor }),
    ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).code).toBe('WC_REASON_REQUIRED');
  });

  it('clears the reason when a deposit goes back to PROCESSING for a retry', async () => {
    // WAITING_CONFIRM → PROCESSING is the retry and re-match path. Leaving the old reason on
    // the row would have the console show a deposit as waiting on something already resolved.
    const txnId = await newDeposit('st-retry');
    await withTx(db, (tx) =>
      status.transition(tx, { txnId, from: 'NEW', to: 'PROCESSING', actor }),
    );
    await withTx(db, (tx) =>
      status.transition(tx, {
        txnId,
        from: 'PROCESSING',
        to: 'WAITING_CONFIRM',
        reason: 'ROOROO_DEPOSIT_FAILED',
        actor,
      }),
    );
    await withTx(db, (tx) =>
      status.transition(tx, { txnId, from: 'WAITING_CONFIRM', to: 'PROCESSING', actor }),
    );

    const row = await depositRow(txnId);
    expect(row.status).toBe('PROCESSING');
    expect(row.wc_reason).toBeNull();
    expect(row.claimed_at).not.toBeNull();
  });

  it('requires a note when marking a deposit failed', async () => {
    // decisions.md §5: "mark failed needs NO approval (reason required)". FAILED is final, so
    // the reason is the only record of why a deposit was closed without crediting.
    const txnId = await newDeposit('st-failed-nonote');
    await withTx(db, (tx) =>
      status.transition(tx, { txnId, from: 'NEW', to: 'PROCESSING', actor }),
    );

    const error = await withTx(db, (tx) =>
      status.transition(tx, { txnId, from: 'PROCESSING', to: 'FAILED', actor }),
    ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).code).toBe('FAILED_NOTE_REQUIRED');
  });

  it('marks a deposit failed with its note on the history row', async () => {
    const txnId = await newDeposit('st-failed');
    await withTx(db, (tx) =>
      status.transition(tx, { txnId, from: 'NEW', to: 'PROCESSING', actor }),
    );
    await withTx(db, (tx) =>
      status.transition(tx, {
        txnId,
        from: 'PROCESSING',
        to: 'FAILED',
        note: 'duplicate of DP-1001, confirmed with the client',
        actor: { userId: DEV_OPERATOR_ID, requestId: uniqueId('st-failed-req') },
      }),
    );

    const row = await depositRow(txnId);
    expect(row.status).toBe('FAILED');
    expect(row.claimed_at).toBeNull();
    const history = await historyOf(txnId);
    expect(history.at(-1)?.note).toBe('duplicate of DP-1001, confirmed with the client');
  });

  describe('refuses a transition the status machine does not allow', () => {
    const cases: readonly { from: string; to: string }[] = [
      { from: 'NEW', to: 'DONE' },
      { from: 'NEW', to: 'WAITING_CONFIRM' },
      { from: 'NEW', to: 'FAILED' },
      { from: 'NEW', to: 'NEW' },
      { from: 'PROCESSING', to: 'NEW' },
      { from: 'PROCESSING', to: 'PROCESSING' },
      { from: 'WAITING_CONFIRM', to: 'DONE' },
      { from: 'WAITING_CONFIRM', to: 'NEW' },
      { from: 'DONE', to: 'PROCESSING' },
      { from: 'FAILED', to: 'PROCESSING' },
    ];

    it.each(cases)('$from to $to', async ({ from, to }) => {
      // Short, because the id is sent to RooRooEx and may be 64 characters at most; with a UUID
      // added, `PROCESSING-PROCESSING` is over it.
      const txnId = await newDeposit(`st-bad-${from.slice(0, 4)}-${to.slice(0, 4)}`);
      const error = await withTx(db, (tx) =>
        status.transition(tx, {
          txnId,
          from: from as 'NEW',
          to: to as 'DONE',
          reason: 'OTHER',
          note: 'n',
          actor,
        }),
      ).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(ApiError);
      expect((error as ApiError).code).toBe('INVALID_STATUS_TRANSITION');
      // Nothing was written: the deposit is still where it was.
      expect((await depositRow(txnId)).status).toBe('NEW');
    });
  });

  it('refuses to move a deposit that is not in the status the caller expected', async () => {
    /**
     * The lost-race case. Two match-engine instances, or a run and an operator, can both
     * decide to move the same deposit. The UPDATE carries `where status = from`, so the second
     * one changes no rows and is told so — rather than overwriting a decision it never saw.
     */
    const txnId = await newDeposit('st-race');
    await withTx(db, (tx) =>
      status.transition(tx, { txnId, from: 'NEW', to: 'PROCESSING', actor }),
    );

    const error = await withTx(db, (tx) =>
      status.transition(tx, { txnId, from: 'NEW', to: 'PROCESSING', actor }),
    ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).code).toBe('STATUS_CHANGED_MEANWHILE');
    expect((error as ApiError).status).toBe(409);

    // One transition happened, not two.
    const history = await historyOf(txnId);
    expect(history.filter((h) => h.to_status === 'PROCESSING')).toHaveLength(1);
  });

  it('reports a deposit that does not exist', async () => {
    const error = await withTx(db, (tx) =>
      status.transition(tx, {
        txnId: '00000000-0000-7000-8000-00000000ffff',
        from: 'NEW',
        to: 'PROCESSING',
        actor,
      }),
    ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).status).toBe(404);
  });

  it('leaves a final deposit alone, as the database insists', async () => {
    // `guard_final` refuses any change to a DONE or FAILED deposit. The service's own
    // transition table says the same thing, so this proves the two agree rather than one
    // quietly relying on the other.
    const txnId = await newDeposit('st-final');
    await withTx(db, (tx) =>
      status.transition(tx, { txnId, from: 'NEW', to: 'PROCESSING', actor }),
    );
    await withTx(db, (tx) =>
      status.transition(tx, { txnId, from: 'PROCESSING', to: 'FAILED', note: 'closed', actor }),
    );

    await expect(
      db
        .updateTable('stp.deposit_transaction')
        .set({ status: 'PROCESSING' })
        .where('txn_id', '=', txnId)
        .execute(),
    ).rejects.toThrow(/is final/i);
  });
});
