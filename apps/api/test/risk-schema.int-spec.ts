import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { closeTestDatabase, DEV_OPERATOR_ID, testDatabase, uniqueId } from './db-harness';

jest.setTimeout(60_000);

const db = testDatabase();

afterAll(async () => {
  await closeTestDatabase();
});

const HASH = 'a'.repeat(64);

interface ReviewSeed {
  readonly depositTxnId?: string;
  readonly status?: 'SENT' | 'APPROVED' | 'REJECTED' | 'TIMEOUT' | 'SUPERSEDED';
  readonly amount?: string;
  readonly decisionSource?: 'VENDOR' | 'LOCAL_APPROVAL' | null;
  readonly vendorRef?: string | null;
}

/** Inserts a deposit review with every required column; returns its id. */
async function insertReview(
  o: ReviewSeed = {},
): Promise<{ reviewId: string; depositTxnId: string }> {
  const reviewId = randomUUID();
  const depositTxnId = o.depositTxnId ?? randomUUID();
  const status = o.status ?? 'SENT';
  const decided = status === 'APPROVED' || status === 'REJECTED';
  const source = decided ? (o.decisionSource ?? 'VENDOR') : null;
  const vendorRef = status === 'APPROVED' && source === 'VENDOR' ? (o.vendorRef ?? 'ref-1') : null;
  await sql`
    insert into risk.risk_review
      (review_id, request_no, deposit_txn_id, direction, customer_id, ledger_provider,
       ledger_cpty_org, ledger_cpty_account, currency, amount, external_transaction_id, payload,
       payload_hash, status, decided_at, expires_at, decision_source, vendor_ref, created_by)
    values (${reviewId}::uuid, ${uniqueId('req')}, ${depositTxnId}::uuid, 'CREDIT', ${randomUUID()}::uuid,
            'P', 'ORG', 'ACC', 'USD', ${o.amount ?? '10'}::numeric, ${uniqueId('ext')}, '{}'::jsonb,
            ${HASH}, ${status}, ${decided ? sql`now()` : null}, now() + interval '15 minutes',
            ${source}, ${vendorRef}, ${DEV_OPERATOR_ID}::uuid)`.execute(db);
  return { reviewId, depositTxnId };
}

const setStatus = (id: string, status: string) =>
  sql`update risk.risk_review set status = ${status} where review_id = ${id}::uuid`.execute(db);

describe('risk.risk_review', () => {
  it('refuses a second active review for the same deposit', async () => {
    const first = await insertReview();
    await expect(insertReview({ depositTxnId: first.depositTxnId })).rejects.toThrow(
      /ux_review_active_deposit/,
    );
  });

  it('allows a new review once the first one is REJECTED', async () => {
    const first = await insertReview({ status: 'REJECTED' });
    await expect(insertReview({ depositTxnId: first.depositTxnId })).resolves.toBeDefined();
  });

  it('refuses status changes outside the spec', async () => {
    const rejected = await insertReview({ status: 'REJECTED' });
    await expect(setStatus(rejected.reviewId, 'SENT')).rejects.toThrow(
      /illegal review status transition/,
    );
    const superseded = await insertReview({ status: 'SUPERSEDED' });
    await expect(setStatus(superseded.reviewId, 'TIMEOUT')).rejects.toThrow(
      /illegal review status transition/,
    );
    const approved = await insertReview({ status: 'APPROVED' });
    await expect(setStatus(approved.reviewId, 'REJECTED')).rejects.toThrow(
      /illegal review status transition/,
    );
  });

  it('needs vendor_ref to approve as the risk party', async () => {
    const r = await insertReview();
    await expect(
      sql`update risk.risk_review set status = 'APPROVED', decided_at = now(),
                 decision_source = 'VENDOR' where review_id = ${r.reviewId}::uuid`.execute(db),
    ).rejects.toThrow(/ck_review_approved/);
  });

  it('refuses a local release that names no approval request', async () => {
    // The guard trigger answers before the CHECK would, with the more useful message.
    const r = await insertReview({ status: 'TIMEOUT' });
    await expect(
      sql`update risk.risk_review set status = 'APPROVED', decided_at = now(),
                 decision_source = 'LOCAL_APPROVAL' where review_id = ${r.reviewId}::uuid`.execute(
        db,
      ),
    ).rejects.toThrow(/approved in this transaction/);
  });

  it('refuses a local release from SENT', async () => {
    const r = await insertReview();
    await expect(
      sql`update risk.risk_review set status = 'APPROVED', decided_at = now(),
                 decision_source = 'LOCAL_APPROVAL', approval_request_id = ${randomUUID()}::uuid,
                 decision_reason = 'because' where review_id = ${r.reviewId}::uuid`.execute(db),
    ).rejects.toThrow(/needs a timed-out review/);
  });

  it('refuses a local release without a RISK_OVERRIDE request approved in this transaction', async () => {
    const r = await insertReview({ status: 'TIMEOUT' });
    await expect(
      sql`update risk.risk_review set status = 'APPROVED', decided_at = now(),
                 decision_source = 'LOCAL_APPROVAL', approval_request_id = ${randomUUID()}::uuid,
                 decision_reason = 'because' where review_id = ${r.reviewId}::uuid`.execute(db),
    ).rejects.toThrow(/approved in this transaction/);
  });

  it('refuses a local release for an instruction the risk party already rejected', async () => {
    const rejected = await insertReview({ status: 'REJECTED' });
    // Same deposit and same instruction: copy every instruction column from the rejected review.
    const timedOutId = randomUUID();
    await sql`
      insert into risk.risk_review
        (review_id, request_no, deposit_txn_id, direction, customer_id, ledger_provider,
         ledger_cpty_org, ledger_cpty_account, currency, amount, external_transaction_id, payload,
         payload_hash, status, expires_at, created_by)
      select ${timedOutId}::uuid, ${uniqueId('req')}, deposit_txn_id, direction, customer_id,
             ledger_provider, ledger_cpty_org, ledger_cpty_account, currency, amount,
             external_transaction_id, payload, payload_hash, 'TIMEOUT', expires_at, created_by
        from risk.risk_review where review_id = ${rejected.reviewId}::uuid`.execute(db);
    await expect(
      sql`update risk.risk_review set status = 'APPROVED', decided_at = now(),
                 decision_source = 'LOCAL_APPROVAL', approval_request_id = ${randomUUID()}::uuid,
                 decision_reason = 'because' where review_id = ${timedOutId}::uuid`.execute(db),
    ).rejects.toThrow(/cannot be released locally/);
  });

  it('never changes the instruction of a review', async () => {
    const r = await insertReview();
    await expect(
      sql`update risk.risk_review set amount = 11 where review_id = ${r.reviewId}::uuid`.execute(
        db,
      ),
    ).rejects.toThrow(/instruction of review/);
    await expect(
      sql`delete from risk.risk_review where review_id = ${r.reviewId}::uuid`.execute(db),
    ).rejects.toThrow(/never deleted/);
  });
});

describe('risk.review_decision_inbox', () => {
  async function insertInbox(): Promise<number> {
    const r = await sql<{ inbox_id: string }>`
      insert into risk.review_decision_inbox (request_no, decision, payload_hash, vendor_event_id)
      values (${uniqueId('req')}, 'REJECTED', ${HASH}, ${uniqueId('evt')}) returning inbox_id`.execute(
      db,
    );
    return Number(r.rows[0]?.inbox_id);
  }

  it('keeps what the risk party wrote', async () => {
    const id = await insertInbox();
    await expect(
      sql`update risk.review_decision_inbox set decision = 'APPROVED' where inbox_id = ${id}`.execute(
        db,
      ),
    ).rejects.toThrow(/what the risk party wrote cannot change/);
  });

  it('refuses a second row with the same request and event id', async () => {
    const request = uniqueId('req');
    const event = uniqueId('evt');
    const insert = () =>
      sql`insert into risk.review_decision_inbox (request_no, decision, payload_hash, vendor_event_id)
          values (${request}, 'APPROVED', ${HASH}, ${event})`.execute(db);
    await insert();
    await expect(insert()).rejects.toThrow(/uq_decision_inbox_event/);
  });

  it('is processed once and then frozen', async () => {
    const id = await insertInbox();
    await sql`update risk.review_decision_inbox set processing_state = 'DONE',
                result = 'UNKNOWN_REQUEST', processed_at = now() where inbox_id = ${id}`.execute(
      db,
    );
    await expect(
      sql`update risk.review_decision_inbox set result = 'APPLIED' where inbox_id = ${id}`.execute(
        db,
      ),
    ).rejects.toThrow(/already processed/);
  });
});

describe('risk.completion_report', () => {
  it('moves only its acknowledgement, and only once', async () => {
    const review = await insertReview({ status: 'APPROVED' });
    const reportId = randomUUID();
    await sql`
      insert into risk.completion_report
        (report_id, review_id, request_no, deposit_txn_id, direction, customer_id, ledger_provider,
         ledger_cpty_org, ledger_cpty_account, currency, amount, external_transaction_id,
         rooroo_transaction_id, confirm_source, completed_at, report_payload, report_hash)
      select ${reportId}::uuid, review_id, request_no, deposit_txn_id, direction, customer_id,
             ledger_provider, ledger_cpty_org, ledger_cpty_account, currency, amount,
             external_transaction_id, null, 'EVENT_QUERY', now(), '{}'::jsonb, ${HASH}
        from risk.risk_review where review_id = ${review.reviewId}::uuid`.execute(db);
    await expect(
      sql`update risk.completion_report set amount = 1 where report_id = ${reportId}::uuid`.execute(
        db,
      ),
    ).rejects.toThrow(/cannot change after it is written/);
    await sql`update risk.completion_report set ack_state = 'CONFIRMED', acked_at = now()
              where report_id = ${reportId}::uuid`.execute(db);
    await expect(
      sql`update risk.completion_report set ack_state = 'DISCREPANCY', acked_at = now()
          where report_id = ${reportId}::uuid`.execute(db),
    ).rejects.toThrow(/already acknowledged/);
  });
});

describe('risk.risk_policy', () => {
  it('refuses a change that has no audit event in the same transaction', async () => {
    await expect(
      sql`update risk.risk_policy set enabled = enabled where policy_id = 1`.execute(db),
    ).rejects.toThrow(/no audit event/);
  });
});

describe('what the risk party role can touch', () => {
  /** The only privileges `risk_vendor` may hold: object name + column + privilege. */
  const ALLOWED = [
    ...[
      'request_no',
      'direction',
      'payload',
      'payload_hash',
      'created_at',
      'expires_at',
      'resubmission_of',
    ].map((c) => `v_open_review.${c}.SELECT`),
    ...[
      'request_no',
      'vendor_event_id',
      'received_at',
      'processing_state',
      'result',
      'processed_at',
    ].map((c) => `v_inbox_result.${c}.SELECT`),
    ...[
      'request_no',
      'direction',
      'currency',
      'amount',
      'external_transaction_id',
      'rooroo_transaction_id',
      'confirm_source',
      'completed_at',
      'report_hash',
      'report_payload',
    ].map((c) => `v_completion_report.${c}.SELECT`),
    ...[
      'request_no',
      'vendor_event_id',
      'received_at',
      'processing_state',
      'result',
      'processed_at',
    ].map((c) => `v_completion_ack_result.${c}.SELECT`),
    ...['request_no', 'decision', 'reason', 'vendor_ref', 'payload_hash', 'vendor_event_id'].map(
      (c) => `review_decision_inbox.${c}.INSERT`,
    ),
    ...['request_no', 'ack', 'reason', 'report_hash', 'vendor_event_id'].map(
      (c) => `completion_ack_inbox.${c}.INSERT`,
    ),
  ].sort();

  it('holds exactly the allow-listed column privileges in schema risk', async () => {
    const held = await sql<{ item: string }>`
      select c.relname || '.' || a.attname || '.' || p.priv as item
        from pg_class c
        join pg_namespace n on n.oid = c.relnamespace and n.nspname = 'risk'
        join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
        cross join (values ('SELECT'), ('INSERT'), ('UPDATE'), ('REFERENCES')) as p (priv)
       where c.relkind in ('r', 'v', 'p')
         and has_column_privilege('risk_vendor', c.oid, a.attnum, p.priv)`.execute(db);
    expect(held.rows.map((r) => r.item).sort()).toEqual(ALLOWED);
  });

  it('holds no table-level DELETE, TRUNCATE or TRIGGER, and no function EXECUTE', async () => {
    const tables = await sql<{ relname: string }>`
      select c.relname from pg_class c
        join pg_namespace n on n.oid = c.relnamespace and n.nspname = 'risk'
        cross join (values ('DELETE'), ('TRUNCATE'), ('TRIGGER')) as p (priv)
       where c.relkind in ('r', 'v', 'p') and has_table_privilege('risk_vendor', c.oid, p.priv)`.execute(
      db,
    );
    expect(tables.rows).toEqual([]);
    const fns = await sql<{ proname: string }>`
      select p.proname from pg_proc p
        join pg_namespace n on n.oid = p.pronamespace
       where (n.nspname = 'risk' or (n.nspname = 'iam' and p.proname = 'risk_override_approved'))
         and has_function_privilege('risk_vendor', p.oid, 'EXECUTE')`.execute(db);
    expect(fns.rows).toEqual([]);
  });

  it('can use schema risk and no other schema of this system', async () => {
    const usage = await sql<{ nspname: string; ok: boolean }>`
      select nspname, has_schema_privilege('risk_vendor', nspname, 'USAGE') as ok
        from pg_namespace where nspname in ('risk', 'raw', 'stp', 'customer', 'iam', 'audit')`.execute(
      db,
    );
    const byName = Object.fromEntries(usage.rows.map((r) => [r.nspname, r.ok]));
    expect(byName).toEqual({
      risk: true,
      raw: false,
      stp: false,
      customer: false,
      iam: false,
      audit: false,
    });
  });
});
