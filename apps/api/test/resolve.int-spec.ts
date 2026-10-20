import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/main';
import { AuthService } from '../src/modules/auth/auth.service';
import { MatchEngineService } from '../src/modules/stp/match-engine.service';
import {
  createTestCustomer,
  createTestWhitelistEntry,
  DEV_OPERATOR_ID,
  requireDevSeed,
  testDatabase,
  TEST_PEPPER,
  uniqueBankAccount,
  senderOf,
  entryAccountOf,
  uniqueId,
  viewerUser,
} from './db-harness';
import { testDatabaseUrl } from './load-test-env';

jest.setTimeout(120_000);

/**
 * The HTTP surface for the two Waiting Confirm actions.
 *
 * The service's own rules are covered beside it (`resolve.service.int-spec.ts`). What is tested
 * here is only what the transport adds: who may call it, what the body must contain, and the
 * answer the console branches on.
 */
const PASSWORD = 'a-long-enough-dev-password';
const db = testDatabase();
let app: INestApplication;
let server: Parameters<typeof request>[0];
let operator = '';
let viewer = '';
let engine: MatchEngineService;

beforeAll(async () => {
  process.env.DATABASE_URL = testDatabaseUrl();
  process.env.NODE_ENV = 'test';
  process.env.AUTH_PEPPER = TEST_PEPPER;
  await requireDevSeed();
  const v = await viewerUser();

  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = moduleRef.createNestApplication();
  configureApp(app);
  await app.init();
  server = app.getHttpServer();
  engine = app.get(MatchEngineService);

  const auth = app.get(AuthService);
  await auth.setPassword(DEV_OPERATOR_ID, PASSWORD, uniqueId('resolve-setup'));
  await auth.setPassword(v.userId, PASSWORD, uniqueId('resolve-setup'));
  operator = await signIn('lena');
  viewer = await signIn(v.username);
});

afterAll(async () => {
  await app.close();
});

async function signIn(username: string): Promise<string> {
  const res = await request(server)
    .post('/api/v1/auth/login')
    .set('x-requested-with', 'XMLHttpRequest')
    .send({ username, password: PASSWORD })
    .expect(201);
  const cookies = res.headers['set-cookie'] as unknown as string[];
  return cookies.map((c) => c.split(';')[0]).join('; ');
}

const act = (txnId: string, action: string, body: object = {}, cookie = operator) =>
  request(server)
    .post(`/api/v1/deposits/${txnId}/${action}`)
    .set('Cookie', cookie)
    .set('x-requested-with', 'XMLHttpRequest')
    .send(body);

/** A deposit in Waiting Confirm with NO_CUSTOMER_MATCH, through the real intake and engine. */
async function waiting(
  label: string,
): Promise<{ txnId: string; account: ReturnType<typeof uniqueBankAccount> }> {
  const account = uniqueBankAccount();
  const res = await request(server)
    .post('/api/v1/deposits/manual')
    .set('Cookie', operator)
    .set('x-requested-with', 'XMLHttpRequest')
    .set('idempotency-key', uniqueId(`idem-${label}`))
    .send({
      rail: 'FIAT',
      transactionId: uniqueId(label),
      currency: 'AUD',
      amount: '250.50',
      occurredAt: '2026-10-08T01:02:03.000Z',
      ...senderOf(account),
    })
    .expect(201);

  await engine.runOnce(uniqueId(`run-${label}`), { batchSize: 200 });
  const txnId = res.body.txnId as string;
  const row = await db
    .selectFrom('stp.deposit_transaction')
    .select(['status', 'wc_reason'])
    .where('txn_id', '=', txnId)
    .executeTakeFirstOrThrow();
  if (row.status !== 'WAITING_CONFIRM')
    throw new Error(`expected WAITING_CONFIRM, got ${row.status}`);
  return { txnId, account };
}

const statusOf = (txnId: string) =>
  db
    .selectFrom('stp.deposit_transaction')
    .select(['status', 'wc_reason', 'customer_id'])
    .where('txn_id', '=', txnId)
    .executeTakeFirstOrThrow();

describe('POST /deposits/:txnId/rematch', () => {
  it('matches and reports the new state, so the console does not have to guess', async () => {
    const { txnId, account } = await waiting('http-rematch');
    const customer = await createTestCustomer();
    await createTestWhitelistEntry({
      customerId: customer.customerId,
      entryType: 'FIAT_ACCOUNT',
      currency: 'AUD',
      ...entryAccountOf(account),
    });

    const res = await act(txnId, 'rematch').expect(200);

    expect(res.body).toMatchObject({
      txnId,
      result: 'MATCHED',
      status: 'PROCESSING',
      reason: null,
    });
    expect((await statusOf(txnId)).customer_id).toBe(customer.customerId);
  });

  it('reports the reason it is still waiting on when nothing matched', async () => {
    const { txnId } = await waiting('http-rematch-no');

    const res = await act(txnId, 'rematch').expect(200);

    expect(res.body).toMatchObject({
      result: 'NO_MATCH',
      status: 'WAITING_CONFIRM',
      reason: 'NO_CUSTOMER_MATCH',
    });
  });

  it('refuses a viewer, who may read the queue but not act on it', async () => {
    const { txnId } = await waiting('http-rematch-viewer');
    const res = await act(txnId, 'rematch', {}, viewer).expect(403);
    expect(res.body.code).toBe('PERMISSION_DENIED');
  });

  it('refuses a request with no CSRF header', async () => {
    const { txnId } = await waiting('http-rematch-csrf');
    await request(server)
      .post(`/api/v1/deposits/${txnId}/rematch`)
      .set('Cookie', operator)
      .expect(403);
  });

  it('refuses an unauthenticated request', async () => {
    // With the CSRF header, so this tests the missing SESSION. Without it the answer is 403
    // from the CSRF check, which runs first on purpose — see SessionGuard.
    await request(server)
      .post('/api/v1/deposits/00000000-0000-7000-8000-00000000ffff/rematch')
      .set('x-requested-with', 'XMLHttpRequest')
      .expect(401);
  });

  it('refuses a transaction id that is not a uuid', async () => {
    // Without the pipe this reaches the query as text and comes back as a database error.
    await act('not-a-uuid', 'rematch').expect(400);
  });

  it('reports a deposit that does not exist', async () => {
    const res = await act('00000000-0000-7000-8000-00000000ffff', 'rematch').expect(404);
    expect(res.body.code).toBe('DEPOSIT_NOT_FOUND');
  });
});

describe('POST /deposits/:txnId/fail', () => {
  it('closes the deposit and reports it', async () => {
    const { txnId } = await waiting('http-fail');

    const res = await act(txnId, 'fail', { reason: 'Payment was recalled by the sender' }).expect(
      200,
    );

    expect(res.body).toMatchObject({ txnId, status: 'FAILED' });
    expect((await statusOf(txnId)).status).toBe('FAILED');
  });

  it('refuses a missing reason with a 400, before anything is touched', async () => {
    /**
     * decisions.md §5: a reason is required. Refused by the DTO rather than by the service, so
     * the answer is a 400 naming the field instead of a 422 about a rule — and the deposit is
     * never moved. FAILED is final, so a move made on the way to refusing would be permanent.
     */
    const { txnId } = await waiting('http-fail-missing');

    const res = await act(txnId, 'fail', {}).expect(400);
    expect(res.body.code).toBe('VALIDATION_FAILED');
    expect((await statusOf(txnId)).status).toBe('WAITING_CONFIRM');
  });

  it('refuses a reason that is only whitespace', async () => {
    const { txnId } = await waiting('http-fail-blank');
    await act(txnId, 'fail', { reason: '   ' }).expect(400);
    expect((await statusOf(txnId)).status).toBe('WAITING_CONFIRM');
  });

  it('refuses a field nobody declared', async () => {
    // A body that could set `status` would let an operator close a deposit as DONE — crediting
    // nobody while the record says the money arrived.
    const { txnId } = await waiting('http-fail-extra');
    await act(txnId, 'fail', { reason: 'ok', status: 'DONE' }).expect(400);
  });

  it('refuses a viewer', async () => {
    const { txnId } = await waiting('http-fail-viewer');
    await act(txnId, 'fail', { reason: 'no' }, viewer).expect(403);
  });

  it('keeps the reason on the status history, which is the only record of why', async () => {
    const { txnId } = await waiting('http-fail-history');
    await act(txnId, 'fail', { reason: 'Duplicate of BCB-2026-100481' }).expect(200);

    const last = await db
      .selectFrom('stp.status_history')
      .select(['to_status', 'note', 'changed_by'])
      .where('txn_id', '=', txnId)
      .orderBy('history_id', 'desc')
      .executeTakeFirstOrThrow();
    expect(last).toMatchObject({
      to_status: 'FAILED',
      note: 'Duplicate of BCB-2026-100481',
      changed_by: DEV_OPERATOR_ID,
    });
  });
});
