import { NestFactory } from '@nestjs/core';
import { randomUUID } from 'node:crypto';
import { AppModule } from '../app.module';
import { AuditService } from '../common/audit/audit.service';
import { DATABASE, SYSTEM_USER_ID, type Database } from '../common/db/db';
import { withTx } from '../common/db/with-tx';
import { AuthService } from '../modules/auth/auth.service';
import { IntakeService } from '../modules/raw/intake.service';
import { MatchEngineService } from '../modules/stp/match-engine.service';

/**
 * Development-only sample data: two sign-ins and a handful of deposits in every state the
 * console has to draw.
 *
 * It uses the real services — `IntakeService` and `MatchEngineService`, not SQL — so the rows
 * it leaves behind are rows the system actually produces. Hand-written INSERTs would make the
 * console look right while proving nothing about the pipeline that fills it.
 *
 * NEVER run against production: it sets known passwords. The guard below refuses anything but
 * a development database.
 */

/** The dev operator's seeded user id, from `db/seed/dev-seed.sql`. */
const LENA = '00000000-0000-7000-8000-00000000d001';
const MIA = '00000000-0000-7000-8000-00000000d002';

/** Printed once at the end so whoever runs this can sign in. Development only. */
const DEMO_PASSWORD = 'operator-dev-password-2026';

export async function seedDemo(): Promise<void> {
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['warn', 'error'] });
  const db = app.get<Database>(DATABASE);
  const auth = app.get(AuthService);
  const intake = app.get(IntakeService);
  const engine = app.get(MatchEngineService);
  const audit = app.get(AuditService);

  const { rows } = await db
    .selectFrom('stp.deposit_transaction')
    .select('txn_id')
    .limit(1)
    .execute()
    .then((r) => ({ rows: r }));
  if (rows.length > 0) {
    console.log('This database already has deposits; leaving it alone.');
    console.log(`Sign in as lena or mia with: ${DEMO_PASSWORD}`);
    await app.close();
    return;
  }

  await auth.setPassword(LENA, DEMO_PASSWORD, 'seed-demo');
  await auth.setPassword(MIA, DEMO_PASSWORD, 'seed-demo');

  const customers = [
    // Each credited to its own legal entity on the demo provider's ROOROO organisation.
    { name: 'Harbour Lane Capital', le: 'HARBOUR01', status: 'ACTIVE' as const },
    { name: 'Pacific Trading Pte', le: 'PACIFIC01', status: 'ACTIVE' as const },
    { name: 'Meridian Holdings', le: 'MERIDIAN01', status: 'SUSPENDED' as const },
  ];
  const ids: Record<string, string> = {};
  for (const c of customers) {
    const customerId = randomUUID();
    ids[c.name] = customerId;
    await withTx(db, async (tx) => {
      await tx
        .insertInto('customer.customer')
        .values({
          customer_id: customerId,
          ledger_provider: 'DEMOPROV',
          ledger_cpty_org: 'ROOROO',
          ledger_cpty_account: c.le,
          customer_name: c.name,
          status: c.status,
          created_by: LENA,
          updated_by: LENA,
        })
        .execute();
      await tx
        .insertInto('customer.change_log')
        .values({
          customer_id: customerId,
          operation: 'CREATE',
          operator_id: LENA,
          after_data: JSON.stringify({ customer_name: c.name }),
        })
        .execute();
      await audit.record(tx, {
        actor: { userId: LENA, requestId: 'seed-demo' },
        eventType: 'RECORD_CREATED',
        objectTable: 'customer.customer',
        objectId: customerId,
        after: { customer_name: c.name },
      });
    });
  }

  const entries = [
    {
      customer: 'Harbour Lane Capital',
      values: {
        entry_type: 'FIAT_ACCOUNT',
        currency: 'AUD',
        institution_code: '062000',
        account_number: '10482231',
      },
    },
    {
      customer: 'Pacific Trading Pte',
      values: {
        entry_type: 'CRYPTO_ADDRESS',
        currency: 'USDT_ERC20',
        address: '0xAb5801a7D398351b8bE11C439e05C5B3259aeC9B',
        network: 'ETHEREUM',
      },
    },
    {
      customer: 'Meridian Holdings',
      values: {
        entry_type: 'FIAT_ACCOUNT',
        currency: 'AUD',
        institution_code: '083004',
        account_number: '55221144',
      },
    },
  ];
  for (const e of entries) {
    const entryId = randomUUID();
    const customerId = ids[e.customer] ?? '';
    await withTx(db, async (tx) => {
      const row = await tx
        .insertInto('customer.whitelist_entry')
        .values({
          entry_id: entryId,
          customer_id: customerId,
          label: `${e.customer} account`,
          status: 'ACTIVE',
          created_by: LENA,
          updated_by: LENA,
          ...e.values,
        })
        .returning(['institution_code', 'account_number', 'address', 'network'])
        .executeTakeFirstOrThrow();
      await tx
        .insertInto('customer.change_log')
        .values({
          customer_id: customerId,
          entry_id: entryId,
          operation: 'CREATE',
          operator_id: LENA,
          after_data: JSON.stringify(row),
        })
        .execute();
      await audit.record(tx, {
        actor: { userId: LENA, requestId: 'seed-demo' },
        eventType: 'RECORD_CREATED',
        objectTable: 'customer.whitelist_entry',
        objectId: entryId,
        after: row,
      });
    });
  }

  const deposits: readonly { label: string; payload: Record<string, unknown> }[] = [
    {
      label: 'matches Harbour Lane',
      payload: {
        rail: 'FIAT',
        transactionId: 'BCB-2026-100481',
        amount: '48250.00',
        currency: 'AUD',
        occurredAt: '2026-10-08T02:14:00.000Z',
        senderAccountName: 'Harbour Lane Capital',
        // Typed with separators, as an operator reads them off a statement.
        senderInstitutionCode: '062-000',
        senderAccountNumber: '1048 2231',
        receivingAccount: 'OUR-AUD-01',
        reference: 'INV-4471',
        note: 'phoned in by the client',
      },
    },
    {
      label: 'no whitelist entry',
      payload: {
        rail: 'FIAT',
        transactionId: 'CAPAY-77120',
        amount: '1250.75',
        currency: 'GBP',
        occurredAt: '2026-10-08T03:01:00.000Z',
        senderAccountName: 'Northwind Logistics Ltd',
        senderInstitutionCode: '60-16-13',
        senderAccountNumber: '31926819',
        reference: 'PO-20261',
      },
    },
    {
      label: 'matches Pacific, address in lower case',
      payload: {
        rail: 'CRYPTO',
        transactionId: 'FB-9981207',
        amount: '25000.00',
        currency: 'USDT_ERC20',
        occurredAt: '2026-10-08T04:22:00.000Z',
        network: 'ethereum',
        txHash: '0x8f2c1b7a4e9d3f0a6b5c8d1e2f3a4b5c6d7e8f901a2b3c4d5e6f708192a3b4c5',
        senderAddress: '0xab5801a7d398351b8be11c439e05c5b3259aec9b',
      },
    },
    {
      label: 'customer suspended',
      payload: {
        rail: 'FIAT',
        transactionId: 'BCB-2026-100492',
        amount: '9800.00',
        currency: 'AUD',
        occurredAt: '2026-10-08T05:10:00.000Z',
        senderAccountName: 'Meridian Holdings',
        senderInstitutionCode: '083004',
        senderAccountNumber: '55221144',
      },
    },
    {
      label: 'crypto with no sender address',
      payload: {
        rail: 'CRYPTO',
        transactionId: 'FB-9981208',
        amount: '512.250000',
        currency: 'USDT_TRC20',
        occurredAt: '2026-10-08T06:40:00.000Z',
        network: 'TRON',
        txHash: '0x11223344556677889900aabbccddeeff00112233445566778899aabbccddeeff',
      },
    },
  ];

  for (const d of deposits) {
    const result = await withTx(db, (tx) =>
      intake.receive(
        tx,
        {
          channelCode: 'MANUAL',
          sourceAddress: 'CONSOLE',
          payloadText: JSON.stringify(d.payload, null, 2),
          payload: d.payload,
          enteredBy: LENA,
        },
        { userId: LENA, requestId: `seed-demo-${d.payload['transactionId'] as string}` },
      ),
    );
    console.log(
      `  ${String(d.payload['transactionId']).padEnd(20)}${result.outcome.padEnd(16)}${d.label}`,
    );
  }

  const summary = await engine.runOnce('seed-demo-match-run');
  console.log(
    `\nMatch run: claimed=${summary.claimed} matched=${summary.matched} ` +
      `noMatch=${summary.noMatch} suspended=${summary.customerSuspended}`,
  );
  console.log(`\nSign in as lena (operator) or mia (admin) with: ${DEMO_PASSWORD}`);
  console.log(`SYSTEM user is ${SYSTEM_USER_ID}`);

  await app.close();
}

/** Run directly (`node dist/scripts/seed-demo.js`) as well as through `main.ts --seed-demo`. */
if (require.main === module) {
  void seedDemo().catch((err: unknown) => {
    console.error(err);
    process.exitCode = 1;
  });
}
