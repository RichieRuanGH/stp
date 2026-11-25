import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { createDatabase, SYSTEM_USER_ID, type Database } from '../src/common/db/db';
import { loadConfig, type AppConfig } from '../src/config/app-config';
import { testDatabaseUrl } from './load-test-env';

/**
 * The integration-test database handle, shared by every test in a file.
 *
 * There is no per-test reset, and that is deliberate. The schema is append-only by design:
 * `audit.event_log`, `stp.status_history`, `stp.deposit_sender_key`, `customer.change_log` and
 * nine other tables carry triggers that refuse DELETE and TRUNCATE, `audit.chain_head` cannot
 * be rolled back without breaking the hash chain, and an `iam.user_role` row cannot be removed
 * at all while fewer than two active human Admins exist. Emptying tables between tests would
 * mean fighting the rules under test.
 *
 * So each test isolates itself by identity instead: `uniqueId()` for every transaction ID,
 * event ID and request ID, and assertions scoped to those values rather than to row counts.
 * `pnpm db:reset-test` gives a clean slate when one is wanted, by dropping the schema and
 * re-applying it.
 */
let db: Database | null = null;

/**
 * A pepper for tests only.
 *
 * Fixed and in plain sight on purpose: it protects nothing, it exists so `loadConfig` can
 * build, and tests that hash a password must agree with each other across files. The real one
 * comes from `STP_AUTH_PEPPER` in the environment and is never in the repository.
 */
export const TEST_PEPPER = 'integration-test-pepper-not-a-secret-000000';

export function testConfig(): AppConfig {
  return loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: testDatabaseUrl(),
    AUTH_PEPPER: TEST_PEPPER,
  });
}

export function testDatabase(): Database {
  db ??= createDatabase(testConfig());
  return db;
}

export async function closeTestDatabase(): Promise<void> {
  await db?.destroy();
  db = null;
}

/**
 * A value no other test will produce, for columns with a uniqueness rule.
 *
 * Prefixed so a leftover row in the test database says which test wrote it, and suffixed with
 * a UUID rather than a counter because files run in separate processes and counters collide.
 */
export function uniqueId(prefix: string): string {
  return `${prefix}-${randomUUID()}`;
}

/**
 * A unique EVM address, in mixed case.
 *
 * `ux_whitelist_crypto_active` is UNIQUE on network + address + tag among active entries, so a
 * test that hard-codes an address collides with itself the second time the suite runs against the same
 * database — and this database is append-only by design. Mixed case on purpose: a provider
 * sends the EIP-55 checksum form, which is the case that must still match.
 */
export function uniqueEvmAddress(): string {
  const hex = randomUUID().replaceAll('-', '') + randomUUID().replaceAll('-', '');
  // Upper-case the letters so the value exercises the normalisation rather than sidestepping it.
  return `0x${hex.slice(0, 40).toUpperCase()}`;
}

/** A bank account as a deposit's sender or a whitelist entry holds it. */
export interface BankAccount {
  readonly institutionCode: string;
  readonly accountNumber: string;
}

/**
 * A unique bank account, so a whitelist entry built from it cannot collide with another test's
 * on `ux_whitelist_fiat_active` (UNIQUE on institution + account among active entries) — and this
 * database keeps every row the suite has ever written.
 *
 * Digits, as a BSB and a domestic account number are. The institution code is 6 digits; the
 * account number 12, inside the 3-to-11 and 4-to-34 the database accepts.
 */
export function uniqueBankAccount(): BankAccount {
  const digits = (n: number) =>
    Array.from({ length: n }, () => Math.floor(Math.random() * 10)).join('');
  return { institutionCode: digits(6), accountNumber: digits(12) };
}

/** The account as a deposit payload carries it (`senderInstitutionCode`, `senderAccountNumber`). */
export const senderOf = (account: BankAccount) => ({
  senderInstitutionCode: account.institutionCode,
  senderAccountNumber: account.accountNumber,
});

/** The account as a whitelist entry carries it (`institutionCode`, `accountNumber`). */
export const entryAccountOf = (account: BankAccount) => ({
  institutionCode: account.institutionCode,
  accountNumber: account.accountNumber,
});

/** Seeded by `db/seed/dev-seed.sql`. A human who holds `DEPOSIT_MANUAL_ENTRY`. */
export const DEV_OPERATOR_ID = '00000000-0000-7000-8000-00000000d001';

/** Seeded by `db/seed/dev-seed.sql`. A human ADMIN. */
export const DEV_ADMIN_ID = '00000000-0000-7000-8000-00000000d002';

/**
 * Registers a channel and a source address, so the raw module can be tested on a channel that
 * is not MANUAL.
 *
 * Only MANUAL is seeded, because this sprint has only manual entry (`CLAUDE.md`). But the raw
 * layer's whole purpose is to serve every channel, and rules that differ by channel —
 * `ck_raw_entered_by` forbids an enterer on a webhook and requires one on MANUAL — cannot be
 * tested with one channel. `stp.channel` and `stp.channel_source` carry no insert guards, so a
 * test channel is a plain row and nothing is worked around.
 */
export async function registerTestChannel(
  channelCode: string,
  sourceAddress = 'webhook.test',
): Promise<{ channelCode: string; sourceAddress: string }> {
  const db = testDatabase();
  await db
    .insertInto('stp.channel')
    .values({ channel_code: channelCode, channel_name: `Test ${channelCode}`, status: 'ACTIVE' })
    .onConflict((oc) => oc.column('channel_code').doNothing())
    .execute();
  await db
    .insertInto('stp.channel_source')
    .values({
      channel_code: channelCode,
      source_address: sourceAddress,
      status: 'ACTIVE',
      note: 'Created by an integration test',
    })
    .onConflict((oc) => oc.columns(['channel_code', 'source_address']).doNothing())
    .execute();
  return { channelCode, sourceAddress };
}

/**
 * Opens a session row and returns its id.
 *
 * Needed because `audit.event_log.session_id` is a foreign key to `iam.session`, and
 * `ck_event_session` *requires* a session for every DATA_VIEW event and for the login and
 * logout events — so those paths cannot be tested with an invented UUID. Sessions are the auth
 * module's job; this is the minimum row that satisfies the table's own rules.
 */
export async function openTestSession(userId: string = DEV_OPERATOR_ID): Promise<string> {
  const sessionId = randomUUID();
  await testDatabase()
    .insertInto('iam.session')
    .values({
      session_id: sessionId,
      // The column requires exactly 32 bytes: the real token hash is SHA-256 of the cookie
      // value. A random 32 bytes stands in, since nothing here authenticates with it.
      token_hash: Buffer.from(
        randomUUID().replaceAll('-', '') + randomUUID().replaceAll('-', ''),
        'hex',
      ),
      user_id: userId,
      user_type: 'HUMAN',
      auth_method: 'LOCAL',
      client_ip: '203.0.113.7',
      user_agent: 'integration-test',
      absolute_expires_at: new Date(Date.now() + 8 * 60 * 60 * 1000),
    })
    .execute();
  return sessionId;
}

/**
 * Fails with a readable message if the seed has not been applied, instead of letting every
 * test fail on a foreign key to a user that does not exist.
 */
export async function requireDevSeed(): Promise<void> {
  const row = await testDatabase()
    .selectFrom('iam.user_account')
    .select('user_id')
    .where('user_id', '=', DEV_OPERATOR_ID)
    .executeTakeFirst();
  if (!row) throw new Error('stp_db_test has no dev seed. Run `pnpm db:seed` first.');
}

/** Seeded by `db/seed/dev-seed.sql`. A human ADMIN. */
const VIEWER_ID = '00000000-0000-7000-8000-00000000d003';

/**
 * A human with VIEWER only: no `DEPOSIT_MANUAL_ENTRY`, no `DEPOSIT_RESOLVE`.
 *
 * Needed because both seeded users hold every deposit permission, so nothing in the suite
 * could show a permission guard actually refusing anyone. Created through the schema's own
 * rules — `iam.bootstrap_open()` is what allows it without an approval request — and reused
 * rather than recreated, because an `iam.user_role` row cannot be deleted while fewer than two
 * active human Admins exist.
 */
export async function viewerUser(): Promise<{ userId: string; username: string }> {
  const db = testDatabase();
  const username = 'int_viewer';
  const existing = await db
    .selectFrom('iam.user_account')
    .select('user_id')
    .where('user_id', '=', VIEWER_ID)
    .executeTakeFirst();
  if (existing) return { userId: VIEWER_ID, username };

  const { AuditService } = await import('../src/common/audit/audit.service');
  const audit = new AuditService();
  await db.transaction().execute(async (tx) => {
    await tx
      .insertInto('iam.user_account')
      .values({
        user_id: VIEWER_ID,
        user_type: 'HUMAN',
        username,
        display_name: 'Integration viewer',
        // ck_user_human_email: a HUMAN user must have one.
        email: 'viewer@example.invalid',
        status: 'ACTIVE',
        created_by: SYSTEM_USER_ID,
        updated_by: SYSTEM_USER_ID,
      })
      .execute();
    await audit.record(tx, {
      actor: { userId: DEV_ADMIN_ID, requestId: uniqueId('viewer-setup') },
      eventType: 'RECORD_CREATED',
      objectTable: 'iam.user_account',
      objectId: VIEWER_ID,
      after: { username },
    });

    const role = await tx
      .selectFrom('iam.role')
      .select('role_id')
      .where('role_code', '=', 'VIEWER')
      .executeTakeFirstOrThrow();
    await tx
      .insertInto('iam.user_role')
      .values({ user_id: VIEWER_ID, role_id: role.role_id, granted_by: SYSTEM_USER_ID })
      .execute();
    await audit.record(tx, {
      actor: { userId: DEV_ADMIN_ID, requestId: uniqueId('viewer-setup') },
      eventType: 'RECORD_CREATED',
      objectTable: 'iam.user_role',
      objectId: VIEWER_ID,
      after: { role: 'VIEWER' },
    });
  });

  return { userId: VIEWER_ID, username };
}

/**
 * Creates a customer through the schema's own rules and returns its id.
 *
 * `customer.customer` carries three deferred triggers: `require_change_log` wants a
 * `customer.change_log` row written in the same transaction with `changed_at = now()`,
 * `audit.require_event` wants an audit event naming the table, and `require_change_approval`
 * returns early only because CUSTOMER_CREATE is seeded LOG_ONLY. A fixture that disabled
 * triggers would not prove the application can satisfy them.
 */
export async function createTestCustomer(
  opts: {
    readonly name?: string;
    readonly status?: 'ACTIVE' | 'SUSPENDED' | 'CLOSED';
    /** The customer's RooRooEx account. A unique one is made when none is given. */
    readonly ledger?: { provider: string; cptyOrg: string; cptyAccount: string };
    /** A customer from before the account existed: it has none, and cannot be matched. */
    readonly withoutLedger?: boolean;
  } = {},
): Promise<{
  customerId: string;
  ledger: { provider: string; cptyOrg: string; cptyAccount: string } | null;
}> {
  const db = testDatabase();
  const customerId = randomUUID();
  const ledger = opts.withoutLedger
    ? null
    : (opts.ledger ?? { provider: 'TESTPROV', cptyOrg: 'TESTORG', cptyAccount: uniqueId('le') });
  const requestId = uniqueId('fixture-customer');

  await db.transaction().execute(async (tx) => {
    const row = await tx
      .insertInto('customer.customer')
      .values({
        customer_id: customerId,
        ledger_provider: ledger?.provider ?? null,
        ledger_cpty_org: ledger?.cptyOrg ?? null,
        ledger_cpty_account: ledger?.cptyAccount ?? null,
        customer_name: opts.name ?? `Fixture ${customerId.slice(0, 8)}`,
        status: opts.status ?? 'ACTIVE',
        created_by: DEV_OPERATOR_ID,
        updated_by: DEV_OPERATOR_ID,
      })
      .returningAll()
      .executeTakeFirstOrThrow();

    await tx
      .insertInto('customer.change_log')
      .values({
        customer_id: customerId,
        entry_id: null,
        operation: 'CREATE',
        operator_id: DEV_OPERATOR_ID,
        after_data: JSON.stringify({ customer_name: row.customer_name }),
      })
      .execute();

    await recordFixtureEvent(tx, requestId, 'customer.customer', customerId, {
      customer_name: row.customer_name,
    });
  });

  return { customerId, ledger };
}

/**
 * Creates a whitelist entry and returns its id and the account as the DATABASE stored it.
 *
 * Returned rather than assumed, because `customer.whitelist_normalise` rewrites the account on
 * the way in (letters and digits upper-cased; an EVM address lower-cased). Reading it back is
 * how a test can compare the whitelist's account with a deposit's without assuming either.
 */
export async function createTestWhitelistEntry(entry: {
  readonly customerId: string;
  readonly entryType: 'FIAT_ACCOUNT' | 'CRYPTO_ADDRESS';
  readonly currency: string;
  readonly institutionCode?: string | null;
  readonly accountNumber?: string | null;
  readonly address?: string | null;
  readonly network?: string | null;
  readonly memoTag?: string | null;
  readonly status?: 'ACTIVE' | 'DISABLED';
  /** Why another customer may use the same account. Required when one already does. */
  readonly sharedAccountReason?: string;
}): Promise<{ entryId: string; stored: Record<string, string | null> }> {
  const db = testDatabase();
  const entryId = randomUUID();
  const requestId = uniqueId('fixture-whitelist');

  const stored = await db.transaction().execute(async (tx) => {
    const row = await tx
      .insertInto('customer.whitelist_entry')
      .values({
        entry_id: entryId,
        customer_id: entry.customerId,
        entry_type: entry.entryType,
        label: `Fixture ${entryId.slice(0, 8)}`,
        currency: entry.currency,
        institution_code: entry.institutionCode ?? null,
        account_number: entry.accountNumber ?? null,
        address: entry.address ?? null,
        network: entry.network ?? null,
        memo_tag: entry.memoTag ?? null,
        status: entry.status ?? 'ACTIVE',
        ...(entry.sharedAccountReason ? { shared_account_reason: entry.sharedAccountReason } : {}),
        created_by: DEV_OPERATOR_ID,
        updated_by: DEV_OPERATOR_ID,
      })
      .returning(['institution_code', 'account_number', 'address', 'network', 'memo_tag'])
      .executeTakeFirstOrThrow();

    await tx
      .insertInto('customer.change_log')
      .values({
        customer_id: entry.customerId,
        entry_id: entryId,
        operation: 'CREATE',
        operator_id: DEV_OPERATOR_ID,
        after_data: JSON.stringify(row),
      })
      .execute();

    await recordFixtureEvent(tx, requestId, 'customer.whitelist_entry', entryId, row);
    return row;
  });

  return { entryId, stored };
}

/** The audit event the deferred triggers on these tables require. */
async function recordFixtureEvent(
  tx: Parameters<
    typeof import('../src/common/audit/audit.service').AuditService.prototype.record
  >[0],
  requestId: string,
  objectTable: string,
  objectId: string,
  after: Record<string, unknown>,
): Promise<void> {
  const { AuditService } = await import('../src/common/audit/audit.service');
  await new AuditService().record(tx, {
    actor: { userId: DEV_OPERATOR_ID, requestId },
    eventType: 'RECORD_CREATED',
    objectTable,
    objectId,
    after,
  });
}

/**
 * Changes a fixture customer's status, the way the schema insists.
 *
 * A bare UPDATE is refused: `customer.require_change_log` and `audit.require_event` are deferred
 * triggers, so a change without a change-log row and an audit event in the SAME transaction is
 * accepted statement by statement and refused at COMMIT. A test that needs a suspended customer
 * has to go through the same three writes a real edit does.
 */
export async function setTestCustomerStatus(
  customerId: string,
  status: 'ACTIVE' | 'SUSPENDED' | 'CLOSED',
): Promise<void> {
  const db = testDatabase();
  await db.transaction().execute(async (tx) => {
    const before = await tx
      .selectFrom('customer.customer')
      .select('status')
      .where('customer_id', '=', customerId)
      .executeTakeFirstOrThrow();

    await tx
      .updateTable('customer.customer')
      .set({ status, updated_by: DEV_OPERATOR_ID })
      .where('customer_id', '=', customerId)
      .execute();

    await tx
      .insertInto('customer.change_log')
      .values({
        customer_id: customerId,
        entry_id: null,
        operation: status === 'ACTIVE' ? 'ENABLE' : 'DISABLE',
        operator_id: DEV_OPERATOR_ID,
        before_data: JSON.stringify({ status: before.status }),
        after_data: JSON.stringify({ status }),
      })
      .execute();

    const { AuditService } = await import('../src/common/audit/audit.service');
    await new AuditService().record(tx, {
      actor: { userId: DEV_OPERATOR_ID, requestId: uniqueId('fixture-cust-status') },
      eventType: 'RECORD_UPDATED',
      objectTable: 'customer.customer',
      objectId: customerId,
      before: { status: before.status },
      after: { status },
    });
  });
}

/** Enables or disables a fixture whitelist entry, with the change log and event it requires. */
export async function setTestWhitelistStatus(
  entryId: string,
  status: 'ACTIVE' | 'DISABLED',
): Promise<void> {
  const db = testDatabase();
  await db.transaction().execute(async (tx) => {
    const before = await tx
      .selectFrom('customer.whitelist_entry')
      .select(['status', 'customer_id'])
      .where('entry_id', '=', entryId)
      .executeTakeFirstOrThrow();

    await tx
      .updateTable('customer.whitelist_entry')
      .set({ status, updated_by: DEV_OPERATOR_ID })
      .where('entry_id', '=', entryId)
      .execute();

    await tx
      .insertInto('customer.change_log')
      .values({
        customer_id: before.customer_id,
        entry_id: entryId,
        operation: status === 'ACTIVE' ? 'ENABLE' : 'DISABLE',
        operator_id: DEV_OPERATOR_ID,
        before_data: JSON.stringify({ status: before.status }),
        after_data: JSON.stringify({ status }),
      })
      .execute();

    const { AuditService } = await import('../src/common/audit/audit.service');
    await new AuditService().record(tx, {
      actor: { userId: DEV_OPERATOR_ID, requestId: uniqueId('fixture-wl-status') },
      eventType: 'RECORD_UPDATED',
      objectTable: 'customer.whitelist_entry',
      objectId: entryId,
      before: { status: before.status },
      after: { status },
    });
  });
}

/**
 * Approves a deposit's live risk review, as the risk party would, so crediting can claim it.
 *
 * The engine opens a SENT review when it matches a deposit, and crediting claims only what a review
 * approved; tests about everything AFTER that gate call this. A test about the gate itself does not.
 */
export async function approveDepositReview(txnId: string): Promise<void> {
  await sql`
    update risk.risk_review set status = 'APPROVED', decided_at = now(),
           decision_source = 'VENDOR', vendor_ref = 'test-approval'
     where deposit_txn_id = ${txnId}::uuid and status = 'SENT'`.execute(testDatabase());
}

/**
 * Gives a withdrawal order an APPROVED risk review for exactly its instruction, written straight into
 * the table (fixture rows are inserted straight too, so no review exists for them).
 */
export async function approveWithdrawalReview(withdrawalId: string): Promise<void> {
  await sql`
    insert into risk.risk_review
      (review_id, request_no, withdrawal_id, direction, customer_id, ledger_provider, ledger_cpty_org,
       ledger_cpty_account, currency, amount, external_transaction_id, payload, payload_hash, status,
       decided_at, decision_source, vendor_ref, expires_at, created_by)
    select ${randomUUID()}::uuid, ${uniqueId('req')}, w.withdrawal_id, 'DEBIT', w.customer_id,
           w.ledger_provider, w.ledger_cpty_org, w.ledger_cpty_account, w.currency, w.amount,
           w.external_transaction_id, '{}'::jsonb, ${'c'.repeat(64)}, 'APPROVED', now(), 'VENDOR',
           'test-approval', now() + interval '15 minutes', ${DEV_OPERATOR_ID}::uuid
      from stp.withdrawal_transaction w where w.withdrawal_id = ${withdrawalId}::uuid
       and not exists (select 1 from risk.risk_review r
                        where r.withdrawal_id = w.withdrawal_id and r.status in ('SENT', 'APPROVED'))`.execute(testDatabase());
}
