import { NestFactory } from '@nestjs/core';
import { sql } from 'kysely';
import {
  MockRooRooExClient,
  type MockScenario,
  type RooRooExClient,
  type TransferResult,
} from '@stp/rooroo-ex-client';
import { AppModule } from '../app.module';
import { AuditService } from '../common/audit/audit.service';
import { DATABASE, type Database } from '../common/db/db';
import { withTx } from '../common/db/with-tx';
import { APP_CONFIG, type AppConfig } from '../config/app-config';
import { applied, CustomersService } from '../modules/customers/customers.service';
import { WhitelistService } from '../modules/customers/whitelist.service';
import { IntakeService } from '../modules/raw/intake.service';
import { AccountEventsService } from '../modules/account-events/account-events.service';
import { TransferEventLookup } from '../modules/history-events/transfer-event-lookup.service';
import { CreditingService } from '../modules/stp/crediting.service';
import { LedgerBalanceService } from '../modules/stp/ledger-balance.service';
import { MatchEngineService } from '../modules/stp/match-engine.service';
import { StatusService } from '../modules/stp/status.service';
import { RiskReviewService } from '../modules/risk-core/risk-review.service';

/**
 * `node dist/main.js --seed-waiting-demo [--as <username>]`
 *
 * Puts one deposit in each Waiting Confirm situation the console has to handle, so each can be
 * looked at and tried from the screen.
 *
 * Real services all the way (intake, the match engine, crediting, the customer and whitelist
 * services), so the rows are ones the system produces. The one stand-in is the RooRooEx client:
 * crediting here uses the MOCK client, so nothing is sent to Integral. The failures are staged by
 * telling the mock what to answer, and the call log records them as it would a real answer.
 *
 * It creates demo customers (named "WC Demo …", on a made-up provider) and their whitelist
 * entries; the deposits are named `WC-<case>-<tag>`. Safe to run again: each run uses a new tag
 * and new account numbers.
 *
 * Careful in the console afterwards: this process stays out of Integral, but the console's own
 * Retry and Send again use the real client. On these demo accounts Integral will simply refuse.
 */
type Case =
  | 'NOMATCH'
  | 'SUSPENDED'
  | 'CLOSED'
  | 'NOTREADY'
  | 'NOTSENT'
  | 'REFUSED_ACCT'
  | 'REFUSED_OTHER'
  | 'UNKNOWN'
  | 'CREDITED';

export async function seedWaitingDemo(): Promise<void> {
  const args = process.argv.slice(process.argv.indexOf('--seed-waiting-demo') + 1);
  const asIndex = args.indexOf('--as');
  const username = (asIndex === -1 ? 'lena' : (args[asIndex + 1] ?? 'lena')).trim().toLowerCase();

  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['warn', 'error'] });
  try {
    const db = app.get<Database>(DATABASE);
    const config = app.get<AppConfig>(APP_CONFIG);
    const customers = app.get(CustomersService);
    const whitelist = app.get(WhitelistService);
    const intake = app.get(IntakeService);
    const engine = app.get(MatchEngineService);
    const audit = app.get(AuditService);
    const status = app.get(StatusService);

    const user = await db
      .selectFrom('iam.user_account')
      .select('user_id')
      .where('username', '=', username)
      .where('user_type', '=', 'HUMAN')
      .executeTakeFirst();
    if (!user) throw new Error(`no such user: ${username}`);
    const actor = { userId: user.user_id, requestId: 'seed-waiting-demo' };

    const tag = Date.now().toString(36).slice(-5).toUpperCase();
    let serial = 0;
    const nextAccount = () => `9${tag.replace(/\D/g, '0')}${String(++serial).padStart(3, '0')}`;

    /** A demo customer with one whitelisted bank account; returns the deposit's sender. */
    const makeCustomer = async (
      kind: Case,
      final: 'ACTIVE' | 'SUSPENDED' | 'CLOSED',
    ): Promise<{ readonly name: string; readonly account: string }> => {
      const name = `WC Demo ${kind} ${tag}`;
      const account = nextAccount();
      const created = applied(
        await customers.create(
          {
            name,
            ledgerProvider: 'DEMOPROV',
            ledgerCptyOrg: `WCDEMO${tag}`,
            ledgerCptyAccount: `${kind}${tag}`,
            note: 'Made by the Waiting Confirm demo seed.',
          },
          actor,
        ),
      );
      await whitelist.create(
        {
          customerId: created.customerId,
          entryType: 'FIAT_ACCOUNT',
          label: `${name} account`,
          currencies: ['USD'],
          institutionCode: 'WCDEMO',
          accountNumber: account,
          accountName: name,
        },
        actor,
      );
      if (final !== 'ACTIVE') await customers.update(created.customerId, { status: final }, actor);
      return { name, account };
    };

    const deposits: { readonly kind: Case; readonly txn: string; readonly id: string }[] = [];
    const enter = async (
      kind: Case,
      sender: { name: string; account: string },
      currency = 'USD',
      amount = '12.34',
    ) => {
      const transactionId = `WC-${kind}-${tag}`;
      const payload = {
        rail: 'FIAT',
        transactionId,
        amount,
        currency,
        occurredAt: new Date(Date.now() - 60_000).toISOString(),
        senderAccountName: sender.name,
        senderInstitutionCode: 'WCDEMO',
        senderAccountNumber: sender.account,
        reference: `demo ${kind}`,
        note: 'Waiting Confirm demo: made by the seed script.',
      };
      await withTx(db, (tx) =>
        intake.receive(
          tx,
          {
            channelCode: 'MANUAL',
            sourceAddress: 'CONSOLE',
            payloadText: JSON.stringify(payload, null, 2),
            payload,
            enteredBy: user.user_id,
          },
          { ...actor, requestId: `seed-waiting-${transactionId}` },
        ),
      );
      const row = await db
        .selectFrom('stp.deposit_transaction')
        .select('txn_id')
        .where('provider_txn_id', '=', transactionId)
        .executeTakeFirstOrThrow();
      deposits.push({ kind, txn: transactionId, id: row.txn_id });
    };

    // Customer reasons.
    await enter('NOMATCH', { name: 'Unknown Sender Pty', account: nextAccount() });
    await enter('SUSPENDED', await makeCustomer('SUSPENDED', 'SUSPENDED'));
    await enter('CLOSED', await makeCustomer('CLOSED', 'CLOSED'));
    // RooRoo failures, each staged by what the mock answers.
    await enter('NOTREADY', await makeCustomer('NOTREADY', 'ACTIVE'), 'XYZ'); // no currency mapping
    for (const k of ['NOTSENT', 'REFUSED_ACCT', 'REFUSED_OTHER', 'UNKNOWN', 'CREDITED'] as const) {
      await enter(k, await makeCustomer(k, 'ACTIVE'));
    }

    // Match them all (the only pending deposits are these, or any left from before — fine).
    const matched = await engine.runOnce('seed-waiting-match', { batchSize: 200 });

    // Nothing is credited without the risk party's approval. These are demo deposits, so they are
    // approved here as the risk party would, which lets the staged RooRoo failures happen as before.
    const riskReview = new RiskReviewService();
    const approveDemoReviews = async () => {
      await sql`
        update risk.risk_review r
           set status = 'APPROVED', decided_at = now(), decision_source = 'VENDOR', vendor_ref = 'demo-seed'
          from stp.deposit_transaction d
         where r.deposit_txn_id = d.txn_id and r.status = 'SENT' and d.provider_txn_id like 'WC-%'`.execute(
        db,
      );
    };
    await approveDemoReviews();

    // Credit with the mock, per case. `scenario` is read at every call.
    let scenario: MockScenario = 'success';
    let accountRefusal = false;
    const mock = new MockRooRooExClient(() => scenario);
    const client: RooRooExClient = {
      deposit: async (req, hooks) => {
        const r = await mock.deposit(req, hooks);
        if (!accountRefusal || r.outcome !== 'REJECTED') return r;
        // The refusal an operator most often meets: Integral does not know the account.
        const code = 'Account.ValidationError.Invalid.TradingParty';
        const staged: TransferResult = {
          ...r,
          reason: `refused: ${code}`,
          calls: r.calls.map((c) => ({
            ...c,
            error: `refused: ${code}`,
            response: { status: 'ERROR', errorCode: code },
          })),
        };
        return staged;
      },
      withdraw: (req, hooks) => mock.withdraw(req, hooks),
      newExternalTransactionId: () => mock.newExternalTransactionId(),
      accountBalances: () => mock.accountBalances(),
      customerOrgs: () => mock.customerOrgs(),
      accountEvents: () => mock.accountEvents(),
    };
    // USD is mapped here whatever this process was started with: the demo must reach the client.
    const demoConfig: AppConfig = {
      ...config,
      roorooEx: { ...config.roorooEx, currencyMap: { ...config.roorooEx.currencyMap, USD: 'USD' } },
    };
    const crediting = new CreditingService(
      db,
      client,
      demoConfig,
      status,
      audit,
      new TransferEventLookup(db, new AccountEventsService(client)),
      new LedgerBalanceService(db, client),
      riskReview,
    );

    const staging: Partial<Record<Case, { s: MockScenario; account?: boolean }>> = {
      NOTREADY: { s: 'success' }, // never reaches the client: the currency has no mapping
      NOTSENT: { s: 'not-sent' },
      REFUSED_ACCT: { s: 'reject', account: true },
      REFUSED_OTHER: { s: 'reject' },
      UNKNOWN: { s: 'unknown' },
      CREDITED: { s: 'unconfirmed' },
    };
    for (const d of deposits) {
      const stage = staging[d.kind];
      if (!stage) continue;
      scenario = stage.s;
      accountRefusal = stage.account === true;
      await crediting.runOnce(`seed-waiting-${d.kind}`, { onlyTxnId: d.id });
    }

    // Demo deposits from an earlier run that never reached the client (it would be waiting with no
    // call at all): send them through it now, so a re-run repairs rather than piles up.
    const stuck = await db
      .selectFrom('stp.deposit_transaction as d')
      .select(['d.txn_id', 'd.provider_txn_id'])
      .where('d.provider_txn_id', 'like', 'WC-%')
      .where('d.status', '=', 'WAITING_CONFIRM')
      .where('d.wc_reason', '=', 'ROOROO_DEPOSIT_FAILED')
      .where('d.currency', '<>', 'XYZ')
      .where((eb) =>
        eb.not(
          eb.exists(
            eb
              .selectFrom('stp.rooroo_call_log as l')
              .select('l.call_id')
              .whereRef('l.txn_id', '=', 'd.txn_id'),
          ),
        ),
      )
      .execute();
    for (const d of stuck) {
      const kind = d.provider_txn_id.split('-')[1] as Case;
      const stage = staging[kind];
      if (!stage) continue;
      scenario = stage.s;
      accountRefusal = stage.account === true;
      // A deposit staged before the risk review existed has no review yet: give it one, approved.
      await withTx(db, (tx) => riskReview.open(tx, { kind: 'DEPOSIT', txnId: d.txn_id }));
      await approveDemoReviews();
      await crediting.runOnce(`seed-waiting-${kind}`, {
        onlyTxnId: d.txn_id,
        reopen: { actor, note: 'Demo seed: staged again.' },
      });
    }

    const result = await db
      .selectFrom('stp.deposit_transaction')
      .select(['provider_txn_id', 'status', 'wc_reason'])
      .where('provider_txn_id', 'in', [
        ...deposits.map((d) => d.txn),
        ...stuck.map((d) => d.provider_txn_id),
      ])
      .orderBy('created_at')
      .execute();
    console.log(`Match run: claimed=${matched.claimed}. Created:\n`);
    for (const r of result) {
      console.log(`  ${r.provider_txn_id.padEnd(26)}${r.status.padEnd(17)}${r.wc_reason ?? ''}`);
    }
    console.log('\nNothing was sent to Integral. Open the Waiting Confirm page to look at them.');
  } finally {
    await app.close();
  }
}
