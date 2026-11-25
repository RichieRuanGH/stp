import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  MockRooRooExClient,
  type AccountBalancesResult,
  type AccountEvent,
  type AccountEventsResult,
  type CurrencyBalance,
  type MockScenario,
  type RooRooExClient,
  type TransferHooks,
  type TransferRequest,
  type TransferResult,
} from '@stp/rooroo-ex-client';
import { sql } from 'kysely';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/main';
import { AuthService } from '../src/modules/auth/auth.service';
import { ROOROO_EX_CLIENT } from '../src/modules/rooroo-ex/rooroo-ex.token';
import {
  approveWithdrawalReview,
  DEV_ADMIN_ID,
  DEV_OPERATOR_ID,
  requireDevSeed,
  TEST_PEPPER,
  testDatabase,
  uniqueId,
  viewerUser,
} from './db-harness';
import { testDatabaseUrl } from './load-test-env';

export const PASSWORD = 'a-long-enough-dev-password';

/**
 * A RooRooEx stand-in for the withdrawal tests: the mock's transfer scenarios, plus balances the
 * test sets and counters for what was asked of it.
 */
export class FakeRooRoo implements RooRooExClient {
  /** What the transfers do: one of the mock's scenarios. */
  scenario: MockScenario = 'success';
  /** Balances by `cptyOrg`. An organisation not set here answers as a failure. */
  readonly balances = new Map<
    string,
    readonly { cptyAccount: string; balances: CurrencyBalance[] }[]
  >();
  balanceCalls = 0;
  failBalances = false;
  readonly withdrawals: TransferRequest[] = [];
  /** What `accountEvents` answers with: the events that "exist" on Integral. */
  events: AccountEvent[] = [];
  private readonly mock = new MockRooRooExClient(
    () => this.scenario,
    () => this.events,
  );

  accountEvents(): Promise<AccountEventsResult> {
    return this.mock.accountEvents();
  }

  setBalances(ledger: { cptyOrg: string; cptyAccount: string }, balances: CurrencyBalance[]) {
    const existing = this.balances.get(ledger.cptyOrg) ?? [];
    this.balances.set(ledger.cptyOrg, [
      ...existing.filter((a) => a.cptyAccount !== ledger.cptyAccount),
      { cptyAccount: ledger.cptyAccount, balances },
    ]);
  }

  async accountBalances(provider: string, cptyOrg: string): Promise<AccountBalancesResult> {
    this.balanceCalls += 1;
    const accounts = this.balances.get(cptyOrg);
    if (this.failBalances || !accounts)
      return { ok: false, reason: 'fake: balances not available' };
    return {
      ok: true,
      asOf: new Date(),
      accounts: accounts.map((a) => ({
        ledger: { provider, cptyOrg, cptyAccount: a.cptyAccount },
        balances: a.balances,
      })),
    };
  }

  withdraw(request: TransferRequest, hooks?: TransferHooks): Promise<TransferResult> {
    this.withdrawals.push(request);
    return this.mock.withdraw(request, hooks);
  }

  deposit(request: TransferRequest, hooks?: TransferHooks): Promise<TransferResult> {
    return this.mock.deposit(request, hooks);
  }

  newExternalTransactionId() {
    return this.mock.newExternalTransactionId();
  }

  customerOrgs() {
    return this.mock.customerOrgs();
  }
}

export interface TestApp {
  readonly app: INestApplication;
  readonly server: Parameters<typeof request>[0];
  readonly fake: FakeRooRoo;
  readonly cookies: { readonly lena: string; readonly mia: string; readonly viewer: string };
  close(): Promise<void>;
}

/** The whole application against the test database, with RooRooEx replaced by a `FakeRooRoo`. */
export async function bootApp(): Promise<TestApp> {
  process.env.DATABASE_URL = testDatabaseUrl();
  process.env.NODE_ENV = 'test';
  process.env.AUTH_PEPPER = TEST_PEPPER;
  await requireDevSeed();
  const viewer = await viewerUser();
  const fake = new FakeRooRoo();

  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(ROOROO_EX_CLIENT)
    .useValue(fake)
    .compile();
  const app = moduleRef.createNestApplication();
  configureApp(app);
  await app.init();
  const server = app.getHttpServer();

  const auth = app.get(AuthService);
  for (const id of [DEV_OPERATOR_ID, DEV_ADMIN_ID, viewer.userId]) {
    await auth.setPassword(id, PASSWORD, uniqueId('withdrawal-setup'));
  }
  const signIn = async (username: string): Promise<string> => {
    const res = await request(server)
      .post('/api/v1/auth/login')
      .set('x-requested-with', 'XMLHttpRequest')
      .send({ username, password: PASSWORD })
      .expect(201);
    return (res.headers['set-cookie'] as unknown as string[])
      .map((c) => c.split(';')[0])
      .join('; ');
  };
  return {
    app,
    server,
    fake,
    cookies: {
      lena: await signIn('lena'),
      mia: await signIn('mia'),
      viewer: await signIn(viewer.username),
    },
    close: () => app.close(),
  };
}

/** A request with everything the API asks of a signed-in write. */
export const as = (t: TestApp, who: keyof TestApp['cookies']) => ({
  post: (path: string) =>
    request(t.server)
      .post(path)
      .set('Cookie', t.cookies[who])
      .set('x-requested-with', 'XMLHttpRequest'),
  get: (path: string) =>
    request(t.server)
      .get(path)
      .set('Cookie', t.cookies[who])
      .set('x-requested-with', 'XMLHttpRequest'),
  put: (path: string) =>
    request(t.server)
      .put(path)
      .set('Cookie', t.cookies[who])
      .set('x-requested-with', 'XMLHttpRequest'),
  delete: (path: string) =>
    request(t.server)
      .delete(path)
      .set('Cookie', t.cookies[who])
      .set('x-requested-with', 'XMLHttpRequest'),
});

export interface RowOptions {
  readonly status?: 'PENDING' | 'PROCESSING' | 'DONE' | 'FAILED' | 'NEEDS_REVIEW';
  readonly amount?: string;
  readonly currency?: string;
  readonly externalId?: string;
  readonly key?: string;
  readonly createdAgo?: string;
  /** When it last changed, e.g. '20 minutes'. The update trigger stamps now(), so only an insert can set it. */
  readonly updatedAgo?: string;
  /** `none`: leave the PENDING order without a risk approval, so it cannot be sent. */
  readonly risk?: 'approved' | 'none';
}

/** Inserts a withdrawal order straight into the table, for tests that need one in a given state. */
export async function insertWithdrawalRow(customerId: string, o: RowOptions = {}): Promise<string> {
  const id = randomUUID();
  const status = o.status ?? 'PENDING';
  const reason = status === 'FAILED' || status === 'NEEDS_REVIEW' ? 'fixture' : null;
  await sql`
    insert into stp.withdrawal_transaction
      (withdrawal_id, external_transaction_id, idempotency_key, customer_id,
       ledger_provider, ledger_cpty_org, ledger_cpty_account, currency, amount, status,
       failure_reason, rooroo_available, reserved_amount, checked_at, rooroo_transaction_id,
       request_body, entered_by, created_at, updated_at)
    select ${id}::uuid, ${o.externalId ?? uniqueId('wd')}, ${o.key ?? uniqueId('key')}, c.customer_id,
           c.ledger_provider, c.ledger_cpty_org, c.ledger_cpty_account,
           ${o.currency ?? 'USD'}, ${o.amount ?? '10'}::numeric, ${status},
           ${reason}, 1000, 0, now(),
           ${status === 'DONE' ? 'fixture-id' : null},
           '{"fixture":true}'::jsonb, ${DEV_OPERATOR_ID}::uuid,
           now() - ${o.createdAgo ?? '0 seconds'}::interval,
           now() - ${o.updatedAgo ?? o.createdAgo ?? '0 seconds'}::interval
      from customer.customer c where c.customer_id = ${customerId}::uuid`.execute(testDatabase());
  // A PENDING order is one the risk party already approved, unless the test is about that gate.
  if (status === 'PENDING' && o.risk !== 'none') await approveWithdrawalReview(id);
  return id;
}
