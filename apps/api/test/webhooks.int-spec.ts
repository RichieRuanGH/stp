import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/main';
import { signZai } from '@stp/zai-client';
import { findCatalogProblems, readCatalog } from '../src/modules/raw/channel-catalog';
import { ConnectorRegistry } from '../src/modules/raw/channel-connector';
import {
  closeTestDatabase,
  requireDevSeed,
  testDatabase,
  TEST_PEPPER,
  uniqueId,
} from './db-harness';
import { testDatabaseUrl } from './load-test-env';

jest.setTimeout(120_000);

const SECRET = 'zai-int-test-secret-0123456789abcdefghijkl';
const db = testDatabase();
let app: INestApplication;
let server: Parameters<typeof request>[0];

/** Builds the application as the server does. */
async function buildApp(): Promise<INestApplication> {
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const built = moduleRef.createNestApplication();
  configureApp(built);
  await built.init();
  return built;
}

beforeAll(async () => {
  process.env.DATABASE_URL = testDatabaseUrl();
  process.env.NODE_ENV = 'test';
  process.env.AUTH_PEPPER = TEST_PEPPER;
  process.env.ZAI_WEBHOOK_SECRET = SECRET;
  await requireDevSeed();
  app = await buildApp();
  server = app.getHttpServer();
});

afterAll(async () => {
  await app.close();
  await closeTestDatabase();
  delete process.env.ZAI_WEBHOOK_SECRET;
});

describe('the channel catalog', () => {
  it('has the rows, source and rails every connector in code needs', async () => {
    const registry = app.get(ConnectorRegistry);
    expect(registry.all().length).toBeGreaterThan(0);
    // Only this direction: other integration tests leave channels of their own in this database
    // (and so, rightly, "ACTIVE but no connector" is reported for them).
    const problems = findCatalogProblems(registry.all(), await readCatalog(db)).filter(
      (p) => !p.includes('no connector is registered'),
    );
    expect(problems).toEqual([]);
  });
});

const nowSeconds = () => String(Math.floor(Date.now() / 1000));

/** A completed NPP deposit in the shape Zai documents. */
const deposit = (txnId: string, overrides: Record<string, unknown> = {}) => ({
  transactions: {
    id: txnId,
    created_at: new Date(Date.now() - 60_000).toISOString(),
    type: 'deposit',
    type_method: 'npp_payin',
    state: 'successful',
    account_id: 'wallet-1',
    account_type: 'wallet_account',
    amount: 12345,
    currency: 'AUD',
    debit_credit: 'credit',
    payin_details: {
      debtor_name: 'Zoë Nguyễn',
      debtor_bsb: '062-000',
      debtor_account: '10482231',
      remittance_information: 'INV-88',
    },
    ...overrides,
  },
});

/** Posts bytes exactly as given, signed the way Zai signs. */
function send(
  rawBody: string,
  opts: { channel?: string; secret?: string; t?: string; header?: string | null } = {},
  target: Parameters<typeof request>[0] = server,
) {
  const t = opts.t ?? nowSeconds();
  const header =
    opts.header === undefined
      ? `t=${t},v=${signZai(opts.secret ?? SECRET, t, Buffer.from(rawBody, 'utf8'))}`
      : opts.header;
  let req = request(target)
    .post(`/api/v1/webhooks/${opts.channel ?? 'zai'}`)
    .set('content-type', 'application/json');
  if (header !== null) req = req.set('webhooks-signature', header);
  return req.send(rawBody);
}

const rawRowsFor = (eventId: string) =>
  db
    .selectFrom('raw.raw_message')
    .select(['raw_message_id', 'adaptor_result', 'payload_text', 'source_address'])
    .where('channel_code', '=', 'ZAI')
    .where('event_id', '=', eventId)
    .execute();

const depositsFor = (providerTxnId: string) =>
  db
    .selectFrom('stp.deposit_transaction')
    .select(['txn_id', 'amount', 'currency', 'status', 'sender_account_name'])
    .where('channel_code', '=', 'ZAI')
    .where('provider_txn_id', '=', providerTxnId)
    .execute();

const zaiRawCount = () =>
  db
    .selectFrom('raw.raw_message')
    .select((eb) => eb.fn.countAll<string>().as('n'))
    .where('channel_code', '=', 'ZAI')
    .executeTakeFirstOrThrow()
    .then((r) => Number(r.n));

describe('POST /api/v1/webhooks/zai: a signed deposit', () => {
  it('stores the original bytes and creates one NEW deposit, with no session and no CSRF header', async () => {
    const id = uniqueId('zai-ok');
    const body = JSON.stringify(deposit(id));
    const res = await send(body).expect(200);
    expect(res.body.outcome).toBe('CONVERTED');

    const raw = await rawRowsFor(`${id}:successful`);
    expect(raw).toHaveLength(1);
    // Byte for byte, including the multi-byte characters.
    expect(raw[0]?.payload_text).toBe(body);
    expect(raw[0]?.source_address).toBe('ZAI_WEBHOOK');
    expect(raw[0]?.adaptor_result).toBe('CONVERTED');

    const deposits = await depositsFor(id);
    expect(deposits).toHaveLength(1);
    expect(deposits[0]).toMatchObject({
      amount: '123.450000000000000000',
      currency: 'AUD',
      status: 'NEW',
      sender_account_name: 'Zoë Nguyễn',
    });
  });

  it('answers a replay with 200 DUPLICATE and creates nothing more', async () => {
    const id = uniqueId('zai-replay');
    const body = JSON.stringify(deposit(id));
    await send(body).expect(200);
    const again = await send(body).expect(200);
    expect(again.body.outcome).toBe('DUPLICATE');
    expect(await rawRowsFor(`${id}:successful`)).toHaveLength(1);
    expect(await depositsFor(id)).toHaveLength(1);
  });

  it('treats a retry carrying a later updated_at as the same event', async () => {
    const id = uniqueId('zai-retry');
    await send(JSON.stringify(deposit(id, { updated_at: '2026-10-22T00:00:01.000Z' }))).expect(200);
    const retry = await send(
      JSON.stringify(deposit(id, { updated_at: '2026-10-22T00:00:09.000Z' })),
    ).expect(200);
    expect(retry.body.outcome).toBe('DUPLICATE');
    expect(await depositsFor(id)).toHaveLength(1);
  });

  it('survives two identical deliveries arriving at the same moment', async () => {
    const id = uniqueId('zai-race');
    const body = JSON.stringify(deposit(id));
    const [a, b] = await Promise.all([send(body), send(body)]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(await rawRowsFor(`${id}:successful`)).toHaveLength(1);
    expect(await depositsFor(id)).toHaveLength(1);
  });

  it('keeps a deposit with no payer details, with the sender empty', async () => {
    const id = uniqueId('zai-nopayer');
    await send(JSON.stringify(deposit(id, { payin_details: null }))).expect(200);
    const rows = await depositsFor(id);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.sender_account_name).toBeNull();
  });
});

describe('POST /api/v1/webhooks/zai: what is stored without being a deposit', () => {
  it('keeps a non-successful state as IGNORED and creates no deposit', async () => {
    const id = uniqueId('zai-pending');
    const res = await send(JSON.stringify(deposit(id, { state: 'pending' }))).expect(200);
    expect(res.body.outcome).toBe('IGNORED');
    const raw = await rawRowsFor(`${id}:pending`);
    expect(raw).toHaveLength(1);
    expect(raw[0]?.adaptor_result).toBe('IGNORED');
    expect(await depositsFor(id)).toHaveLength(0);
  });

  it('keeps the creation-time test message once, however often it is sent', async () => {
    const body = JSON.stringify({ message: 'Zai callback test' });
    const first = await send(body).expect(200);
    const again = await send(body).expect(200);
    // The first may be a repeat from an earlier run: this database is append-only.
    expect(['IGNORED', 'DUPLICATE']).toContain(first.body.outcome);
    expect(again.body.outcome).toBe('DUPLICATE');
  });

  it('records an unreadable deposit as a parse failure and still answers 200', async () => {
    const id = uniqueId('zai-bad-amount');
    const res = await send(JSON.stringify(deposit(id, { amount: 1.5 }))).expect(200);
    expect(res.body.outcome).toBe('PARSE_FAILED');
    const raw = await rawRowsFor(`${id}:successful`);
    expect(raw[0]?.adaptor_result).toBe('PARSE_FAILED');
    expect(await depositsFor(id)).toHaveLength(0);
  });
});

describe('POST /api/v1/webhooks/zai: what is refused and not stored', () => {
  it.each([
    ['a wrong key', { secret: 'a-different-secret-0123456789abcdefghijkl' }],
    ['a missing header', { header: null }],
    ['a malformed header', { header: 'nonsense' }],
    ['an old timestamp', { t: String(Math.floor(Date.now() / 1000) - 3600) }],
  ])('401 for %s, and nothing is stored', async (_label, opts) => {
    const before = await zaiRawCount();
    const id = uniqueId('zai-refused');
    await send(JSON.stringify(deposit(id)), opts).expect(401);
    expect(await zaiRawCount()).toBe(before);
    expect(await depositsFor(id)).toHaveLength(0);
  });

  it('401 for a body changed after signing', async () => {
    const id = uniqueId('zai-tamper');
    const body = JSON.stringify(deposit(id));
    const t = nowSeconds();
    const header = `t=${t},v=${signZai(SECRET, t, Buffer.from(body))}`;
    await send(body.replace('12345', '99999'), { header }).expect(401);
    expect(await depositsFor(id)).toHaveLength(0);
  });

  it('400 BODY_NOT_JSON for a correctly signed body that is not JSON, and nothing is stored', async () => {
    const before = await zaiRawCount();
    const res = await send('this is not json').expect(400);
    expect(res.body.code).toBe('BODY_NOT_JSON');
    expect(await zaiRawCount()).toBe(before);
  });

  it('401, not 400, for a body that is not JSON and not signed: the signature comes first', async () => {
    const before = await zaiRawCount();
    await send('this is not json', { secret: 'a-different-secret-0123456789abcdefghijkl' }).expect(
      401,
    );
    expect(await zaiRawCount()).toBe(before);
  });

  it('accepts a signed delivery whatever its content type', async () => {
    const id = uniqueId('zai-texttype');
    const body = JSON.stringify(deposit(id));
    const t = nowSeconds();
    const res = await request(server)
      .post('/api/v1/webhooks/zai')
      .set('content-type', 'text/plain')
      .set('webhooks-signature', `t=${t},v=${signZai(SECRET, t, Buffer.from(body, 'utf8'))}`)
      .send(body)
      .expect(200);
    expect(res.body.outcome).toBe('CONVERTED');
  });

  it('404 for a channel that has no connector', async () => {
    await send('{}', { channel: 'nosuchchannel' }).expect(404);
  });

  it('401 for /webhooks/manual: manual entries never arrive that way', async () => {
    await send('{}', { channel: 'manual' }).expect(401);
  });

  it('403 when the channel is disabled, and nothing is stored', async () => {
    await db
      .updateTable('stp.channel')
      .set({ status: 'DISABLED' })
      .where('channel_code', '=', 'ZAI')
      .execute();
    try {
      const before = await zaiRawCount();
      const id = uniqueId('zai-disabled');
      await send(JSON.stringify(deposit(id))).expect(403);
      expect(await zaiRawCount()).toBe(before);
      expect(await depositsFor(id)).toHaveLength(0);
    } finally {
      await db
        .updateTable('stp.channel')
        .set({ status: 'ACTIVE' })
        .where('channel_code', '=', 'ZAI')
        .execute();
    }
  });

  it('403 when the source is disabled, and nothing is stored', async () => {
    await db
      .updateTable('stp.channel_source')
      .set({ status: 'DISABLED' })
      .where('channel_code', '=', 'ZAI')
      .execute();
    try {
      const before = await zaiRawCount();
      const id = uniqueId('zai-source-off');
      await send(JSON.stringify(deposit(id))).expect(403);
      expect(await zaiRawCount()).toBe(before);
      expect(await depositsFor(id)).toHaveLength(0);
    } finally {
      await db
        .updateTable('stp.channel_source')
        .set({ status: 'ACTIVE' })
        .where('channel_code', '=', 'ZAI')
        .execute();
    }
  });
});

describe('POST /api/v1/webhooks/zai: no key configured', () => {
  it('503, whatever the signature, and nothing is stored', async () => {
    const saved = process.env.ZAI_WEBHOOK_SECRET;
    delete process.env.ZAI_WEBHOOK_SECRET;
    const unconfigured = await buildApp();
    try {
      const before = await zaiRawCount();
      const id = uniqueId('zai-nokey');
      await send(JSON.stringify(deposit(id)), {}, unconfigured.getHttpServer()).expect(503);
      expect(await zaiRawCount()).toBe(before);
      expect(await depositsFor(id)).toHaveLength(0);
    } finally {
      await unconfigured.close();
      process.env.ZAI_WEBHOOK_SECRET = saved;
    }
  });
});
