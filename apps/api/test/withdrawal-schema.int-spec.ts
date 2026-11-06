import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import {
  closeTestDatabase,
  createTestCustomer,
  DEV_ADMIN_ID,
  DEV_OPERATOR_ID,
  requireDevSeed,
  testDatabase,
  uniqueId,
  viewerUser,
} from './db-harness';

jest.setTimeout(60_000);

const db = testDatabase();

beforeAll(async () => {
  await requireDevSeed();
});

afterAll(async () => {
  await closeTestDatabase();
});

interface Overrides {
  readonly externalId?: string;
  readonly key?: string;
  readonly status?: string;
  readonly failureReason?: string | null;
  readonly enteredBy?: string;
  readonly rooTxn?: string | null;
  readonly resolvedBy?: string | null;
  readonly resolutionNote?: string | null;
}

/** Inserts a withdrawal row with every required column; returns its id. */
async function insertWithdrawal(customerId: string, o: Overrides = {}): Promise<string> {
  const id = randomUUID();
  const status = o.status ?? 'PENDING';
  const reason =
    o.failureReason !== undefined
      ? o.failureReason
      : status === 'FAILED' || status === 'NEEDS_REVIEW'
        ? 'because'
        : null;
  await sql`
    insert into stp.withdrawal_transaction
      (withdrawal_id, external_transaction_id, idempotency_key, customer_id,
       ledger_provider, ledger_cpty_org, ledger_cpty_account, currency, amount, status,
       failure_reason, rooroo_available, reserved_amount, checked_at, rooroo_transaction_id,
       request_body, entered_by, resolved_by, resolved_at, resolution_note)
    select ${id}::uuid, ${o.externalId ?? uniqueId('wd')}, ${o.key ?? uniqueId('key')}, c.customer_id,
           c.ledger_provider, c.ledger_cpty_org, c.ledger_cpty_account, 'USD', 10, ${status},
           ${reason}, 100, 0, now(), ${o.rooTxn ?? null},
           '{"a":1}'::jsonb, ${o.enteredBy ?? DEV_OPERATOR_ID}::uuid,
           ${o.resolvedBy ?? null}::uuid,
           case when ${o.resolvedBy ?? null}::uuid is null then null else now() end,
           ${o.resolutionNote ?? null}
      from customer.customer c where c.customer_id = ${customerId}::uuid`.execute(db);
  return id;
}

const setStatus = (id: string, status: string, reason: string | null = null) =>
  sql`update stp.withdrawal_transaction set status = ${status}, failure_reason = ${reason}
      where withdrawal_id = ${id}::uuid`.execute(db);

describe('stp.withdrawal_transaction', () => {
  it('refuses a second withdrawal whose external id differs only in case', async () => {
    const { customerId } = await createTestCustomer();
    const ext = uniqueId('Wd');
    await insertWithdrawal(customerId, { externalId: ext });
    await expect(insertWithdrawal(customerId, { externalId: ext.toLowerCase() })).rejects.toThrow(
      /duplicate key/,
    );
  });

  it('requires failure_reason exactly for FAILED and NEEDS_REVIEW', async () => {
    const { customerId } = await createTestCustomer();
    await expect(
      insertWithdrawal(customerId, {
        status: 'DONE',
        failureReason: 'x',
        rooTxn: 'r1',
      }),
    ).rejects.toThrow(/ck_failure_reason/);
    await expect(
      insertWithdrawal(customerId, { status: 'FAILED', failureReason: null }),
    ).rejects.toThrow(/ck_failure_reason/);
  });

  it('treats DONE and FAILED as final and lets NEEDS_REVIEW only be resolved', async () => {
    const { customerId } = await createTestCustomer();
    const done = await insertWithdrawal(customerId);
    await setStatus(done, 'PROCESSING');
    await sql`update stp.withdrawal_transaction set status = 'DONE', rooroo_transaction_id = 'r9'
              where withdrawal_id = ${done}::uuid`.execute(db);
    await expect(setStatus(done, 'FAILED', 'late')).rejects.toThrow(/final/);

    const review = await insertWithdrawal(customerId);
    await setStatus(review, 'PROCESSING');
    await setStatus(review, 'NEEDS_REVIEW', 'unknown');
    await expect(setStatus(review, 'PENDING')).rejects.toThrow(/transition/);
    await sql`update stp.withdrawal_transaction
                 set status = 'FAILED', failure_reason = 'not debited',
                     resolved_by = ${DEV_OPERATOR_ID}::uuid, resolved_at = now(),
                     resolution_note = 'checked in Integral'
               where withdrawal_id = ${review}::uuid`.execute(db);

    const review2 = await insertWithdrawal(customerId);
    await setStatus(review2, 'PROCESSING');
    await setStatus(review2, 'NEEDS_REVIEW', 'unknown');
    await sql`update stp.withdrawal_transaction
                 set status = 'DONE', failure_reason = null,
                     resolved_by = ${DEV_ADMIN_ID}::uuid, resolved_at = now(),
                     resolution_note = 'debited per Integral'
               where withdrawal_id = ${review2}::uuid`.execute(db);
  });

  it('freezes request_body and the amount', async () => {
    const { customerId } = await createTestCustomer();
    const id = await insertWithdrawal(customerId);
    await expect(
      sql`update stp.withdrawal_transaction set request_body = '{"b":2}'::jsonb
          where withdrawal_id = ${id}::uuid`.execute(db),
    ).rejects.toThrow(/cannot change/);
    await expect(
      sql`update stp.withdrawal_transaction set amount = 11 where withdrawal_id = ${id}::uuid`.execute(
        db,
      ),
    ).rejects.toThrow(/cannot change/);
  });

  it('only accepts an entered_by who holds WITHDRAWAL_ENTRY', async () => {
    const { customerId } = await createTestCustomer();
    const viewer = await viewerUser();
    await expect(insertWithdrawal(customerId, { enteredBy: viewer.userId })).rejects.toThrow(
      /may not enter withdrawals/,
    );
  });

  it('requires a resolution note of at least five characters', async () => {
    const { customerId } = await createTestCustomer();
    const id = await insertWithdrawal(customerId);
    await setStatus(id, 'PROCESSING');
    await setStatus(id, 'NEEDS_REVIEW', 'unknown');
    await expect(
      sql`update stp.withdrawal_transaction
             set status = 'FAILED', failure_reason = 'x', resolved_by = ${DEV_OPERATOR_ID}::uuid,
                 resolved_at = now(), resolution_note = 'ok'
           where withdrawal_id = ${id}::uuid`.execute(db),
    ).rejects.toThrow(/ck_resolution/);
  });
});

describe('stp.withdrawal_entry_lock', () => {
  it('allows one lock row per customer', async () => {
    const { customerId } = await createTestCustomer();
    const insert = () =>
      sql`insert into stp.withdrawal_entry_lock
            (customer_id, session_token, held_by, acquired_at, renewed_at, expires_at, hard_expires_at)
          values (${customerId}::uuid, ${randomUUID()}::uuid, ${DEV_OPERATOR_ID}::uuid, now(), now(),
                  now() + interval '2 minutes', now() + interval '10 minutes')`.execute(db);
    await insert();
    await expect(insert()).rejects.toThrow(/duplicate key/);
  });
});

describe('stp.ledger_balance with a WITHDRAWAL source', () => {
  it('accepts a withdrawal balance without a record and still requires one for a deposit', async () => {
    const { ledger } = await createTestCustomer();
    if (!ledger) throw new Error('fixture has a ledger');
    const put = (source: string, record: string | null) =>
      sql`insert into stp.ledger_balance
            (ledger_provider, ledger_cpty_org, ledger_cpty_account, currency, balance, available,
             source, source_record_id, as_of)
          values (${ledger.provider}, ${ledger.cptyOrg}, ${ledger.cptyAccount}, ${uniqueId('C').slice(0, 12)},
                  1, 1, ${source}, ${record}::bigint, now())`.execute(db);
    await put('WITHDRAWAL', null);
    await expect(put('DEPOSIT', null)).rejects.toThrow(/ck_ledger_balance_record/);
    await expect(put('REFRESH', '1')).rejects.toThrow(/ck_ledger_balance_record/);
  });
});

describe('permissions and approval type', () => {
  it('grants the three permissions to the operator and the admin', async () => {
    for (const user of [DEV_OPERATOR_ID, DEV_ADMIN_ID]) {
      for (const perm of ['WITHDRAWAL_ENTRY', 'WITHDRAWAL_APPROVE', 'WITHDRAWAL_RESOLVE']) {
        const r = await sql<{ ok: boolean }>`
          select iam.has_permission(${user}::uuid, ${perm}) as ok`.execute(db);
        expect(r.rows[0]?.ok).toBe(true);
      }
    }
  });

  it('registers WITHDRAWAL_ENTRY as a request type with a LOG_ONLY policy', async () => {
    const r = await sql<{ mode: string; maker: string; approver: string }>`
      select p.mode, t.maker_permission as maker, t.approve_permission as approver
        from iam.approval_policy p join iam.dict_request_type t on t.code = p.request_type
       where p.request_type = 'WITHDRAWAL_ENTRY'`.execute(db);
    expect(r.rows[0]).toEqual({
      mode: 'LOG_ONLY',
      maker: 'WITHDRAWAL_ENTRY',
      approver: 'WITHDRAWAL_APPROVE',
    });
  });

  it('rejects a WITHDRAWAL_ENTRY approval request without an event_id', async () => {
    await expect(
      sql`insert into iam.approval_request
            (request_id, request_type, status, proposed_data, reason, requested_by)
          values (${randomUUID()}::uuid, 'WITHDRAWAL_ENTRY', 'PENDING', '{"payload":{}}'::jsonb,
                  'test', ${DEV_OPERATOR_ID}::uuid)`.execute(db),
    ).rejects.toThrow(/ck_request_target/);
  });
});
