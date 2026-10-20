import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/main';
import { AuthService } from '../src/modules/auth/auth.service';
import {
  DEV_OPERATOR_ID,
  requireDevSeed,
  testDatabase,
  TEST_PEPPER,
  uniqueId,
  viewerUser,
} from './db-harness';
import { testDatabaseUrl } from './load-test-env';

jest.setTimeout(120_000);

const PASSWORD = 'a-long-enough-dev-password';
const db = testDatabase();
let app: INestApplication;
let server: Parameters<typeof request>[0];
let operatorCookie = '';
let viewerCookie = '';

beforeAll(async () => {
  process.env.DATABASE_URL = testDatabaseUrl();
  process.env.NODE_ENV = 'test';
  process.env.AUTH_PEPPER = TEST_PEPPER;
  await requireDevSeed();
  const viewer = await viewerUser();

  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = moduleRef.createNestApplication();
  configureApp(app);
  await app.init();
  server = app.getHttpServer();

  const auth = app.get(AuthService);
  await auth.setPassword(DEV_OPERATOR_ID, PASSWORD, uniqueId('manual-setup'));
  await auth.setPassword(viewer.userId, PASSWORD, uniqueId('manual-setup'));
  operatorCookie = await signIn('lena');
  viewerCookie = await signIn(viewer.username);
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

const fiat = (transactionId: string) => ({
  rail: 'FIAT',
  transactionId,
  amount: '48250.00',
  currency: 'AUD',
  occurredAt: '2026-10-08T02:14:00.000Z',
  senderAccountName: 'Harbour Lane Capital',
  senderInstitutionCode: '062-000',
  senderAccountNumber: '1048 2231',
  receivingAccount: 'OUR-AUD-01',
  reference: 'INV-4471',
  note: 'phoned in by the client',
});

/** The request a signed-in operator makes, with everything the API requires on a write. */
const post = (body: object, cookie = operatorCookie, idempotencyKey?: string) => {
  const req = request(server)
    .post('/api/v1/deposits/manual')
    .set('Cookie', cookie)
    .set('x-requested-with', 'XMLHttpRequest');
  if (idempotencyKey) req.set('idempotency-key', idempotencyKey);
  return req.send(body);
};

const depositsFor = (providerTxnId: string) =>
  db
    .selectFrom('stp.deposit_transaction')
    .selectAll()
    .where('provider_txn_id', '=', providerTxnId)
    .execute();

describe('POST /deposits/manual', () => {
  it('stores the deposit and returns it', async () => {
    const transactionId = uniqueId('me-ok');
    const res = await post(fiat(transactionId)).expect(201);

    expect(res.body).toMatchObject({
      providerTxnId: transactionId,
      status: 'NEW',
      asset: 'AUD',
      // Trimmed by the response mapper, not the raw numeric(38,18) scale.
      grossAmount: '48250.00',
      customerName: null,
    });
    expect(res.body.txnId).toMatch(/^[0-9a-f-]{36}$/);

    const [deposit] = await depositsFor(transactionId);
    expect(deposit?.status).toBe('NEW');
    // Written by the match engine later, not here.
    expect(deposit?.customer_id).toBeNull();
  });

  it('records the operator who entered it, and the original message', async () => {
    const transactionId = uniqueId('me-attrib');
    const res = await post(fiat(transactionId)).expect(201);

    const raw = await db
      .selectFrom('raw.raw_message')
      .select(['entered_by', 'adaptor_result', 'payload_text'])
      .where('raw_message_id', '=', String(res.body.rawMessageId))
      .executeTakeFirstOrThrow();

    // `ck_raw_entered_by` requires a human on MANUAL, and `raw.check_manual_entry` requires
    // that human to hold DEPOSIT_MANUAL_ENTRY. This is the signed-in operator, never a
    // value from the request body.
    expect(raw.entered_by).toBe(DEV_OPERATOR_ID);
    expect(raw.adaptor_result).toBe('CONVERTED');
    // Kept byte for byte: the evidence of what was actually submitted.
    expect(JSON.parse(raw.payload_text).transactionId).toBe(transactionId);
  });

  it('stores the sender account the operator typed, normalised', async () => {
    // Typed with separators, as they appear on a statement. The database normalises.
    const transactionId = uniqueId('me-key');
    const res = await post(fiat(transactionId)).expect(201);

    const sender = await db
      .selectFrom('stp.deposit_transaction')
      .select(['sender_institution_code', 'sender_account_number'])
      .where('txn_id', '=', res.body.txnId)
      .executeTakeFirstOrThrow();
    expect(sender).toEqual({
      sender_institution_code: '062000',
      sender_account_number: '10482231',
    });
  });

  it('refuses a repeated transaction ID and stores nothing', async () => {
    // `CLAUDE.md`: "A repeated transaction ID on MANUAL returns 409 DUPLICATE_TRANSACTION_ID
    // and stores nothing."
    const transactionId = uniqueId('me-dup');
    await post(fiat(transactionId)).expect(201);

    const res = await post(fiat(transactionId)).expect(409);
    expect(res.body.code).toBe('DUPLICATE_TRANSACTION_ID');

    expect(await depositsFor(transactionId)).toHaveLength(1);
  });

  it('refuses a repeat that differs only in letter case', async () => {
    // decisions.md §1 and `ux_txn_manual_txn_id_ci`: the duplicate check ignores case.
    const transactionId = uniqueId('me-case').toLowerCase();
    await post(fiat(transactionId)).expect(201);
    const res = await post(fiat(transactionId.toUpperCase())).expect(409);
    expect(res.body.code).toBe('DUPLICATE_TRANSACTION_ID');
  });
});

describe('POST /deposits/manual: a double-click', () => {
  /**
   * The guide section 7: "The API also accepts an `Idempotency-Key` header so a double-click
   * returns the first response instead of a 409."
   *
   * Without it the second click is indistinguishable from entering the same deposit twice,
   * and the operator is told their deposit is a duplicate — of itself. They then go looking
   * for a deposit they think failed.
   */
  it('returns the first deposit rather than a conflict', async () => {
    const transactionId = uniqueId('me-idem');
    const key = uniqueId('click');

    const first = await post(fiat(transactionId), operatorCookie, key).expect(201);
    const second = await post(fiat(transactionId), operatorCookie, key).expect(200);

    expect(second.body.txnId).toBe(first.body.txnId);
    expect(await depositsFor(transactionId)).toHaveLength(1);
  });

  it('still refuses a genuine duplicate sent under a different key', async () => {
    // Two deliberate entries of the same transaction ID are a duplicate, however they are
    // keyed. The idempotency key covers a repeated REQUEST, not a repeated deposit.
    const transactionId = uniqueId('me-idem-2');
    await post(fiat(transactionId), operatorCookie, uniqueId('click-a')).expect(201);
    const res = await post(fiat(transactionId), operatorCookie, uniqueId('click-b')).expect(409);
    expect(res.body.code).toBe('DUPLICATE_TRANSACTION_ID');
  });

  it('refuses an idempotency key that is not a sane value', async () => {
    // It becomes `raw.raw_message.event_id`, which is a dedupe key. An unbounded header value
    // would end up in that column and in the audit trail.
    const res = await post(fiat(uniqueId('me-idem-3')), operatorCookie, 'x'.repeat(300));
    expect(res.status).toBe(400);
  });

  it('answers a retried failed entry with the same refusal, not a server error', async () => {
    /**
     * The retry an idempotency key exists for: the first answer was lost on the way back, so
     * the console sends the same request again. The first attempt was refused and kept as
     * PARSE_FAILED, which has no deposit — and looking one up for the replay used to end in a
     * 500 claiming the deposit "was stored but could not be read back".
     */
    const key = uniqueId('click');
    const body = { ...fiat(uniqueId('me-idem-fail')), amount: '0' };
    await post(body, operatorCookie, key).expect(422);

    const retry = await post(body, operatorCookie, key);
    expect(retry.status).toBe(422);
    expect(retry.body.code).toBe('DEPOSIT_NOT_UNDERSTOOD');
    expect(retry.body.message).toMatch(/amount/i);
  });

  it('refuses a key reused for an entry with different contents', async () => {
    // Answering with the first deposit would tell the operator their corrected amount was
    // saved, when what is stored is the old one.
    const transactionId = uniqueId('me-idem-reuse');
    const key = uniqueId('click');
    await post(fiat(transactionId), operatorCookie, key).expect(201);

    const res = await post({ ...fiat(transactionId), amount: '99.00' }, operatorCookie, key);
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('IDEMPOTENCY_KEY_REUSED');

    const [deposit] = await depositsFor(transactionId);
    expect(deposit?.amount).toMatch(/^48250\.0+$/);
  });

  it('treats the same contents in a different field order as the same request', async () => {
    // The comparison is on what was entered, not on the bytes: a client that builds its body
    // in another order is still repeating itself.
    const transactionId = uniqueId('me-idem-order');
    const key = uniqueId('click');
    const body = fiat(transactionId);
    const first = await post(body, operatorCookie, key).expect(201);

    const reordered = Object.fromEntries(Object.entries(body).reverse());
    const second = await post(reordered, operatorCookie, key).expect(200);
    expect(second.body.txnId).toBe(first.body.txnId);
  });
});

describe('POST /deposits/manual: who may do it', () => {
  it('refuses someone without DEPOSIT_MANUAL_ENTRY', async () => {
    const res = await post(fiat(uniqueId('me-perm')), viewerCookie).expect(403);
    expect(res.body.code).toBe('PERMISSION_DENIED');
    expect(await depositsFor('me-perm')).toEqual([]);
  });

  it('records the refusal, so a run of them is visible', async () => {
    const before = await db
      .selectFrom('audit.event_log')
      .select((eb) => eb.fn.countAll<string>().as('n'))
      .where('event_type', '=', 'ACCESS_DENIED')
      .executeTakeFirstOrThrow();

    await post(fiat(uniqueId('me-perm-audit')), viewerCookie).expect(403);

    const after = await db
      .selectFrom('audit.event_log')
      .select((eb) => eb.fn.countAll<string>().as('n'))
      .where('event_type', '=', 'ACCESS_DENIED')
      .executeTakeFirstOrThrow();
    expect(Number(after.n)).toBe(Number(before.n) + 1);
  });

  it('refuses an unauthenticated request', async () => {
    await request(server)
      .post('/api/v1/deposits/manual')
      .set('x-requested-with', 'XMLHttpRequest')
      .send(fiat(uniqueId('me-anon')))
      .expect(401);
  });

  it('refuses a request with no CSRF header', async () => {
    await request(server)
      .post('/api/v1/deposits/manual')
      .set('Cookie', operatorCookie)
      .send(fiat(uniqueId('me-csrf')))
      .expect(403);
  });
});

describe('POST /deposits/manual: what is refused, and what is kept', () => {
  /**
   * Two different kinds of bad input, deliberately answered differently.
   *
   * A MALFORMED REQUEST — an amount sent as a number, a field nobody declared — is a broken
   * client, not an operator's attempt. 400, nothing stored.
   *
   * A FAILED ATTEMPT — an amount of zero, an account number that does not fit its format — is
   * something a person tried to do. Richie, 2026-10-08: keep the record. 422, and the original
   * message is stored as PARSE_FAILED with a `raw.adaptor_error` row saying why.
   */
  it('rejects an amount sent as a number, storing nothing', async () => {
    const transactionId = uniqueId('me-numamt');
    const res = await post({ ...fiat(transactionId), amount: 48250.0 }).expect(400);
    expect(res.body.code).toBe('VALIDATION_FAILED');

    const raw = await db
      .selectFrom('raw.raw_message')
      .select('raw_message_id')
      .where('payload_text', 'like', `%${transactionId}%`)
      .execute();
    expect(raw).toEqual([]);
  });

  it('rejects a field nobody declared, rather than ignoring it', async () => {
    const res = await post({ ...fiat(uniqueId('me-extra')), status: 'DONE' }).expect(400);
    expect(res.body.code).toBe('VALIDATION_FAILED');
  });

  it('keeps the record of an amount of zero, and says why', async () => {
    const transactionId = uniqueId('me-zero');
    const res = await post({ ...fiat(transactionId), amount: '0' }).expect(422);
    expect(res.body.code).toBe('DEPOSIT_NOT_UNDERSTOOD');
    expect(res.body.message).toMatch(/amount/i);

    const raw = await db
      .selectFrom('raw.raw_message as m')
      .innerJoin('raw.adaptor_error as e', 'e.raw_message_id', 'm.raw_message_id')
      .select(['m.adaptor_result', 'e.error_message', 'e.resolution'])
      .where('m.payload_text', 'like', `%${transactionId}%`)
      .executeTakeFirstOrThrow();
    expect(raw.adaptor_result).toBe('PARSE_FAILED');
    expect(raw.resolution).toBe('OPEN');
    expect(raw.error_message).toMatch(/amount/i);

    // No deposit, so the operator's list is not polluted by a failed attempt.
    expect(await depositsFor(transactionId)).toEqual([]);
  });

  it('keeps the record of an account number that does not fit its format', async () => {
    // The database decides this, not the adaptor: `customer.check_account_parts` applies the
    // format. It fails during the deposit write, after the message is stored — which is what the
    // savepoint in IntakeService is for.
    const transactionId = uniqueId('me-badacct');
    const res = await post({ ...fiat(transactionId), senderAccountNumber: '12' }).expect(422);
    expect(res.body.code).toBe('DEPOSIT_NOT_UNDERSTOOD');
    // The database's own sentence here is written for operators — it names the field and the
    // expected shape — so it passes through the filtering of constraint messages untouched.
    expect(res.body.message).toMatch(/Account number is not valid/);

    const raw = await db
      .selectFrom('raw.raw_message')
      .select('adaptor_result')
      .where('payload_text', 'like', `%${transactionId}%`)
      .executeTakeFirstOrThrow();
    expect(raw.adaptor_result).toBe('PARSE_FAILED');
    expect(await depositsFor(transactionId)).toEqual([]);
  });

  it('keeps the record of an institution code with no account number, and names what is missing', async () => {
    // Stored, it would never match anyone and nothing would say why.
    const transactionId = uniqueId('me-halfacct');
    const res = await post({ ...fiat(transactionId), senderAccountNumber: undefined }).expect(422);
    expect(res.body.code).toBe('DEPOSIT_NOT_UNDERSTOOD');
    expect(res.body.message).toMatch(/senderAccountNumber is required/);
    expect(await depositsFor(transactionId)).toEqual([]);
  });

  it('rejects an institution code sent as a number, which has lost its leading zeros', async () => {
    const res = await post({
      ...fiat(uniqueId('me-numinst')),
      senderInstitutionCode: 62000,
    }).expect(400);
    expect(res.body.code).toBe('VALIDATION_FAILED');
  });

  it('keeps the record of an arrival time in the future, and says why', async () => {
    // The console refuses this too, but the console is a convenience, not the guarantee.
    const transactionId = uniqueId('me-future');
    const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    const res = await post({ ...fiat(transactionId), occurredAt: tomorrow }).expect(422);
    expect(res.body.code).toBe('DEPOSIT_NOT_UNDERSTOOD');
    expect(res.body.message).toMatch(/occurredAt/);
    expect(await depositsFor(transactionId)).toEqual([]);
  });

  it('keeps the record of a crypto entry with no transaction hash', async () => {
    // `ck_txn_crypto` requires one, and without it there is no way to look the transfer up on
    // chain — the only thing that settles a dispute about a crypto deposit.
    const transactionId = uniqueId('me-nohash');
    const res = await post({
      rail: 'CRYPTO',
      transactionId,
      amount: '1000.00',
      currency: 'USDT_ERC20',
      occurredAt: '2026-10-08T02:14:00.000Z',
      network: 'ethereum',
    }).expect(422);
    expect(res.body.code).toBe('DEPOSIT_NOT_UNDERSTOOD');
    expect(res.body.message).toMatch(/txHash/i);
  });

  it('accepts a crypto entry exactly as the console sends it', async () => {
    /**
     * The API's half of a contract. This body is the literal that
     * `apps/console/src/pages/manual/ManualEntryPage.submit.test.tsx` asserts the console sends,
     * field for field — only the transaction ID, the hash and the time differ, because MANUAL
     * refuses a repeated ID or hash and the test runs more than once.
     *
     * The console once had no hash field, so every crypto entry it sent was refused (the test
     * above this one shows that refusal). Every test passed anyway, because the console's tests
     * stubbed the API and the API's tests built their own bodies. Changing the console's body
     * means changing this test with it.
     */
    const transactionId = uniqueId('me-console-crypto');
    const txHash = uniqueId('h').replaceAll('-', '');
    const res = await post({
      rail: 'CRYPTO',
      transactionId,
      currency: 'USDT_TRX',
      amount: '25',
      occurredAt: '2026-10-08T02:14:00.000Z',
      network: 'TRON',
      txHash,
      note: 'Client sent the hash by email',
    }).expect(201);

    expect(res.body).toMatchObject({ providerTxnId: transactionId, kind: 'CRYPTO', status: 'NEW' });

    const [deposit] = await depositsFor(transactionId);
    expect(deposit).toMatchObject({ rail: 'CRYPTO', network: 'TRON', tx_hash: txHash });

    // The note lands on the history row that created the deposit, where the reason belongs.
    const history = await db
      .selectFrom('stp.status_history')
      .select(['from_status', 'to_status', 'note'])
      .where('txn_id', '=', res.body.txnId)
      .execute();
    expect(history).toEqual([
      { from_status: null, to_status: 'NEW', note: 'Client sent the hash by email' },
    ]);
  });

  it('lists a manual deposit with who entered it, their note and the end of its hash', async () => {
    // The console could show none of the three. The hash is required because it is how the
    // transfer is looked up on chain, and "who typed this" is the first question an audit asks.
    const transactionId = uniqueId('me-detail');
    const txHash = `0x${uniqueId('h').replaceAll('-', '')}c09b`;
    await post({
      rail: 'CRYPTO',
      transactionId,
      currency: 'USDT_TRX',
      amount: '25',
      occurredAt: '2026-10-08T02:14:00.000Z',
      network: 'TRON',
      txHash,
      note: 'Client sent the hash by email',
    }).expect(201);

    const res = await request(server)
      .get(`/api/v1/deposits?search=${transactionId}`)
      .set('Cookie', operatorCookie)
      .expect(200);

    expect(res.body.rows).toHaveLength(1);
    expect(res.body.rows[0]).toMatchObject({
      enteredBy: 'Lena (dev operator)',
      note: 'Client sent the hash by email',
      txHashDisplay: '****c09b',
    });
  });

  it('accepts a crypto entry with no sender address, which goes to Waiting Confirm later', async () => {
    // decisions.md §3: saved, then NO_CUSTOMER_MATCH. Refusing it would lose a real deposit.
    const transactionId = uniqueId('me-nosender');
    const res = await post({
      rail: 'CRYPTO',
      transactionId,
      amount: '1000.00',
      currency: 'USDT_ERC20',
      occurredAt: '2026-10-08T02:14:00.000Z',
      network: 'ethereum',
      txHash: `0x${uniqueId('h').replaceAll('-', '')}`,
    }).expect(201);

    expect(res.body.status).toBe('NEW');
    expect(res.body.network).toBe('ETHEREUM');
  });
});
