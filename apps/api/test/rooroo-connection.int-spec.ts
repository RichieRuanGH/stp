import { randomBytes } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/main';
import { AuthService } from '../src/modules/auth/auth.service';
import { RooRooSessionStore } from '../src/modules/rooroo-ex/rooroo-session.store';
import {
  DEV_ADMIN_ID,
  DEV_OPERATOR_ID,
  requireDevSeed,
  testDatabase,
  TEST_PEPPER,
  uniqueId,
} from './db-harness';
import { testDatabaseUrl } from './load-test-env';

jest.setTimeout(120_000);

/**
 * The RooRooEx connection page's API, through the real application.
 *
 * What matters here is what the page promises: a save works (including the very first one), a
 * secret left out is kept, and the password and authenticator seed are never in an answer, in the
 * database as plain text, or in the audit log.
 */
const PASSWORD = 'a-long-enough-dev-password';
const SECRET_PASSWORD = 'Sup3r-secret-broker-password';
const SECRET_SEED = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
const NEW_PASSWORD = 'Another-secret-broker-password';

const db = testDatabase();
let app: INestApplication;
let server: Parameters<typeof request>[0];
let admin = '';
let operator = '';

beforeAll(async () => {
  process.env.DATABASE_URL = testDatabaseUrl();
  process.env.NODE_ENV = 'test';
  process.env.AUTH_PEPPER = TEST_PEPPER;
  process.env.SECRET_BOX_KEY = randomBytes(32).toString('base64');
  await requireDevSeed();

  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = moduleRef.createNestApplication();
  configureApp(app);
  await app.init();
  server = app.getHttpServer();

  const auth = app.get(AuthService);
  await auth.setPassword(DEV_ADMIN_ID, PASSWORD, uniqueId('rr-setup'));
  await auth.setPassword(DEV_OPERATOR_ID, PASSWORD, uniqueId('rr-setup'));
  admin = await signIn('mia');
  operator = await signIn('lena');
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

const get = (cookie = admin) =>
  request(server).get('/api/v1/rooroo-ex/connection').set('Cookie', cookie);
const put = (body: object, cookie = admin) =>
  request(server)
    .put('/api/v1/rooroo-ex/connection')
    .set('Cookie', cookie)
    .set('x-requested-with', 'XMLHttpRequest')
    .send(body);

const BASE = {
  baseUrl: 'https://uat.fxinside.net/fxi',
  loginOrg: 'INTDIGI11',
  username: 'robot',
  enabled: false,
};

describe('RooRooEx connection', () => {
  it('saves for the first time or again, and answers with no secret in it', async () => {
    const res = await put({ ...BASE, password: SECRET_PASSWORD, totpSecret: SECRET_SEED }).expect(
      200,
    );

    expect(res.body).toMatchObject({
      configured: true,
      baseUrl: BASE.baseUrl,
      loginOrg: 'INTDIGI11',
      username: 'robot',
      passwordSet: true,
      totpSecretSet: true,
      enabled: false,
      secretKeyConfigured: true,
    });
    const text = JSON.stringify(res.body);
    expect(text).not.toContain(SECRET_PASSWORD);
    expect(text).not.toContain(SECRET_SEED);
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('stores the two secrets sealed, never as the text that was typed', async () => {
    const row = await db
      .selectFrom('stp.rooroo_connection')
      .select(['password_enc', 'totp_secret_enc'])
      .where('connection_id', '=', 1)
      .executeTakeFirstOrThrow();

    for (const sealed of [row.password_enc, row.totp_secret_enc]) {
      expect(sealed).toMatch(/^v1:/);
      expect(sealed).not.toContain(SECRET_PASSWORD);
      expect(sealed).not.toContain(SECRET_SEED);
    }
  });

  it('keeps a secret that is left out, and replaces one that is sent', async () => {
    const before = (await get().expect(200)).body;

    const kept = (await put({ ...BASE, username: 'robot2' }).expect(200)).body;
    expect(kept.username).toBe('robot2');
    expect(kept.passwordChangedAt).toBe(before.passwordChangedAt);
    expect(kept.totpSecretChangedAt).toBe(before.totpSecretChangedAt);

    const changed = (await put({ ...BASE, password: NEW_PASSWORD }).expect(200)).body;
    expect(changed.passwordChangedAt).not.toBe(before.passwordChangedAt);
    expect(changed.totpSecretChangedAt).toBe(before.totpSecretChangedAt);
    expect(JSON.stringify(changed)).not.toContain(NEW_PASSWORD);
  });

  it('writes audit events that carry no secret, and names which one was rotated', async () => {
    const events = await db
      .selectFrom('audit.event_log')
      .select(['event_type', 'before_data', 'after_data', 'detail'])
      .where('object_table', '=', 'stp.rooroo_connection')
      .execute();

    expect(events.map((e) => e.event_type)).toEqual(expect.arrayContaining(['SECRET_ROTATED']));
    const text = JSON.stringify(events);
    for (const secret of [SECRET_PASSWORD, SECRET_SEED, NEW_PASSWORD]) {
      expect(text).not.toContain(secret);
    }
    expect(text).not.toContain('password_enc');
    expect(text).not.toContain('v1:');
  });

  it('refuses something that is not an authenticator seed', async () => {
    const res = await put({ ...BASE, totpSecret: 'not a seed!' }).expect(400);
    expect(JSON.stringify(res.body)).not.toContain('not a seed');
  });

  it('refuses an address that is not https or ends in a slash', async () => {
    await put({ ...BASE, baseUrl: 'http://uat.fxinside.net/fxi' }).expect(400);
    await put({ ...BASE, baseUrl: 'https://uat.fxinside.net/fxi/' }).expect(400);
  });

  it('is for administrators: an operator can neither read nor change it', async () => {
    await get(operator).expect(403);
    await put({ ...BASE }, operator).expect(403);
  });

  it('keeps the session token sealed, for the credentials it was obtained with only', async () => {
    const TOKEN = 'header.payload-of-a-session-token.signature';
    const store = app.get(RooRooSessionStore);
    const version = 'a'.repeat(64);
    const other = 'b'.repeat(64);
    const expiresAt = Date.now() + 3_600_000;

    await store.forConnection(version).save(TOKEN, expiresAt);

    const row = await db
      .selectFrom('stp.rooroo_session')
      .select(['token_enc', 'connection_version'])
      .where('connection_id', '=', 1)
      .executeTakeFirstOrThrow();
    expect(row.token_enc).toMatch(/^v1:/);
    expect(row.token_enc).not.toContain(TOKEN);
    expect(row.token_enc).not.toContain('payload-of-a-session-token');

    expect(await store.forConnection(version).load()).toEqual({ value: TOKEN, expiresAt });
    // A token for other credentials is not offered.
    expect(await store.forConnection(other).load()).toBeNull();

    await store.forConnection(version).clear();
    expect(await store.forConnection(version).load()).toBeNull();
  });

  it('does not offer a token that has expired', async () => {
    const store = app.get(RooRooSessionStore).forConnection('c'.repeat(64));
    // Refused at the door: an expiry in the past is never written.
    await store.save('already-expired-token', Date.now() - 1000);
    expect(await store.load()).toBeNull();
  });
});
