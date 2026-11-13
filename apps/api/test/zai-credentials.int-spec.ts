import { randomBytes } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { sql } from 'kysely';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/main';
import { AuthService } from '../src/modules/auth/auth.service';
import { ZaiClientSource } from '../src/modules/zai/zai.module';
import {
  DEV_ADMIN_ID,
  DEV_OPERATOR_ID,
  requireDevSeed,
  testDatabase,
  TEST_PEPPER,
  uniqueId,
} from './db-harness';
import { testDatabaseUrl } from './load-test-env';
import { must } from './must';

jest.setTimeout(120_000);

/**
 * The Zai credentials page's API, through the real application.
 *
 * What the page promises: a credential is added to a list and not swapped in; exactly one is in use;
 * the client id, secret and scope are never in an answer, in the database as plain text, or in the
 * audit log; and a stored credential cannot be edited.
 */
const PASSWORD = 'a-long-enough-dev-password';
const CLIENT_ID = 'zai-client-id-Sup3rUnique';
const CLIENT_SECRET = 'zai-client-secret-Sup3rUnique';
const SCOPE = 'au_0000.platform-scope-Sup3rUnique';
const SECRETS = [CLIENT_ID, CLIENT_SECRET, SCOPE];
/** What the stubbed Zai issues as a token; it must never come back in an answer. */
const ISSUED_TOKEN = 'issued-token-Sup3rUnique';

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
  await auth.setPassword(DEV_ADMIN_ID, PASSWORD, uniqueId('zai-setup'));
  await auth.setPassword(DEV_OPERATOR_ID, PASSWORD, uniqueId('zai-setup'));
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
  return (res.headers['set-cookie'] as unknown as string[]).map((c) => c.split(';')[0]).join('; ');
}

const list = (cookie = admin) =>
  request(server).get('/api/v1/zai/credentials').set('Cookie', cookie);
const post = (path: string, body?: object, cookie = admin) =>
  request(server)
    .post(path)
    .set('Cookie', cookie)
    .set('x-requested-with', 'XMLHttpRequest')
    .send(body ?? {});

const body = (over: Record<string, unknown> = {}) => ({
  name: uniqueId('Zai'),
  environment: 'PRELIVE',
  tokenUrl: 'https://auth.zai.example/tokens',
  coreApiUrl: 'https://core.zai.example',
  platformApiUrl: 'https://platform.zai.example',
  clientId: CLIENT_ID,
  clientSecret: CLIENT_SECRET,
  scope: SCOPE,
  ...over,
});

interface Credential {
  credentialId: string;
  name: string;
  enabled: boolean;
  environment: string;
}
interface Listing {
  credentials: Credential[];
  inUse: { source: string; credentialId: string | null; name: string | null };
  secretKeyConfigured: boolean;
}

async function add(over: Record<string, unknown> = {}): Promise<Credential> {
  const res = await post('/api/v1/zai/credentials', body(over)).expect(201);
  return res.body as Credential;
}
async function current(): Promise<Listing> {
  return (await list().expect(200)).body as Listing;
}
const enabledOnes = async () =>
  (
    await db
      .selectFrom('stp.zai_credential')
      .select('credential_id')
      .where('enabled', '=', true)
      .execute()
  ).length;

const credentialExists = async (id: string) =>
  (await db
    .selectFrom('stp.zai_credential')
    .select('credential_id')
    .where('credential_id', '=', id)
    .executeTakeFirst()) !== undefined;

describe('adding a credential', () => {
  it('adds it switched off, leaves the others as they are, and never returns a secret', async () => {
    const before = await current();
    const c = await add({ name: uniqueId('Added') });
    expect(c).toMatchObject({ enabled: false, environment: 'PRELIVE' });
    const after = await current();
    expect(after.credentials.length).toBe(before.credentials.length + 1);
    expect(after.credentials.find((x) => x.enabled)?.credentialId).toBe(
      before.credentials.find((x) => x.enabled)?.credentialId,
    );
    const text = JSON.stringify(after) + JSON.stringify(c);
    for (const secret of SECRETS) expect(text).not.toContain(secret);
  });

  it('seals the client id, secret and scope; the database holds no plain value', async () => {
    const c = await add();
    const row = await db
      .selectFrom('stp.zai_credential')
      .selectAll()
      .where('credential_id', '=', c.credentialId)
      .executeTakeFirstOrThrow();
    for (const sealed of [row.client_id_enc, row.client_secret_enc, row.scope_enc]) {
      expect(sealed).toMatch(/^v1:[^:\s]+:[^:\s]+:[^:\s]+$/);
    }
    expect(JSON.stringify(row)).not.toMatch(new RegExp(SECRETS.join('|')));
  });

  it('keeps the secrets out of the audit log', async () => {
    const c = await add();
    const { rows } = await sql<{ n: string }>`
      select count(*)::text as n from audit.event_log
       where object_id = ${c.credentialId}
         and (before_data::text ~ ${SECRETS.join('|')}
              or after_data::text ~ ${SECRETS.join('|')}
              or detail::text ~ ${SECRETS.join('|')})`.execute(db);
    expect(rows[0]?.n).toBe('0');
    const events = await sql<{ event_type: string }>`
      select event_type from audit.event_log where object_id = ${c.credentialId} order by event_id`.execute(
      db,
    );
    expect(events.rows.map((e) => e.event_type)).toEqual(['RECORD_CREATED', 'SECRET_ROTATED']);
  });

  it('with enable, switches it on and the one in use off in the same step', async () => {
    const first = await add({ enable: true });
    const second = await add({ enable: true });
    const after = await current();
    expect(await enabledOnes()).toBe(1);
    expect(after.inUse).toMatchObject({ source: 'DATABASE', credentialId: second.credentialId });
    expect(after.credentials.find((x) => x.credentialId === first.credentialId)?.enabled).toBe(
      false,
    );
  });

  it('refuses a name that is already used, ignoring case', async () => {
    const name = uniqueId('Same');
    await add({ name });
    const res = await post('/api/v1/zai/credentials', body({ name: name.toUpperCase() })).expect(
      409,
    );
    expect((res.body as { code: string }).code).toBe('DUPLICATE_ZAI_CREDENTIAL_NAME');
  });

  it('refuses a malformed address, an unknown environment and a missing secret', async () => {
    await post('/api/v1/zai/credentials', body({ tokenUrl: 'http://auth.example/tokens' })).expect(
      400,
    );
    await post('/api/v1/zai/credentials', body({ coreApiUrl: 'https://core.example/' })).expect(
      400,
    );
    await post('/api/v1/zai/credentials', body({ environment: 'SANDBOX' })).expect(400);
    await post('/api/v1/zai/credentials', body({ clientSecret: undefined })).expect(400);
    await post('/api/v1/zai/credentials', body({ extra: 'field' })).expect(400);
  });

  it('keeps the production / pre-live choice as typed and presets no address', async () => {
    const live = await add({
      environment: 'PRODUCTION',
      tokenUrl: 'https://my.auth.example/tokens',
    });
    const row = (await current()).credentials.find((x) => x.credentialId === live.credentialId);
    expect(row).toMatchObject({ environment: 'PRODUCTION' });
    expect(live).toMatchObject({ tokenUrl: 'https://my.auth.example/tokens' });
  });

  it('is refused to someone without channel management, for every route', async () => {
    await list(operator).expect(403);
    await post('/api/v1/zai/credentials', body(), operator).expect(403);
    const c = await add();
    await post(`/api/v1/zai/credentials/${c.credentialId}/enable`, {}, operator).expect(403);
    await post(`/api/v1/zai/credentials/${c.credentialId}/test`, {}, operator).expect(403);
    await request(server).get('/api/v1/zai/credentials').expect(401);
  });
});

describe('switching a credential on', () => {
  it('makes exactly one credential the one in use and says which', async () => {
    const a = await add();
    const b = await add();
    const onB = (await post(`/api/v1/zai/credentials/${b.credentialId}/enable`).expect(200))
      .body as Listing;
    expect(onB.inUse).toMatchObject({ source: 'DATABASE', credentialId: b.credentialId });
    expect(await enabledOnes()).toBe(1);

    const onA = (await post(`/api/v1/zai/credentials/${a.credentialId}/enable`).expect(200))
      .body as Listing;
    expect(onA.inUse.credentialId).toBe(a.credentialId);
    expect(onA.credentials.filter((x) => x.enabled).map((x) => x.credentialId)).toEqual([
      a.credentialId,
    ]);
    expect(await enabledOnes()).toBe(1);
  });

  it('puts the one in use first in the list', async () => {
    const c = await add();
    await post(`/api/v1/zai/credentials/${c.credentialId}/enable`).expect(200);
    expect(must((await current()).credentials[0]).credentialId).toBe(c.credentialId);
  });

  it('is a no-op for the one already in use, and writes no new audit event', async () => {
    const c = await add({ enable: true });
    const count = async () =>
      Number(
        (
          await sql<{
            n: string;
          }>`select count(*)::text n from audit.event_log where object_id = ${c.credentialId}`.execute(
            db,
          )
        ).rows[0]?.n,
      );
    const before = await count();
    await post(`/api/v1/zai/credentials/${c.credentialId}/enable`).expect(200);
    expect(await count()).toBe(before);
  });

  it('audits who switched which on, and which it replaced, without a secret', async () => {
    const a = await add({ enable: true });
    const b = await add();
    await post(`/api/v1/zai/credentials/${b.credentialId}/enable`).expect(200);
    const { rows } = await sql<{ detail: { name: string; replaced: { name: string } | null } }>`
      select detail from audit.event_log
       where object_id = ${b.credentialId} and event_type = 'ZAI_CREDENTIAL_ENABLED'`.execute(db);
    expect(rows[0]?.detail).toMatchObject({ name: b.name, replaced: { name: a.name } });
  });

  it('answers 404 for a credential that does not exist, and 400 for a bad id', async () => {
    await post('/api/v1/zai/credentials/00000000-0000-7000-8000-000000000000/enable').expect(404);
    await post('/api/v1/zai/credentials/not-an-id/enable').expect(400);
  });

  it('two people switching at once still leave exactly one in use', async () => {
    const a = await add();
    const b = await add();
    await Promise.all([
      post(`/api/v1/zai/credentials/${a.credentialId}/enable`),
      post(`/api/v1/zai/credentials/${b.credentialId}/enable`),
    ]);
    expect(await enabledOnes()).toBe(1);
  });
});

describe('a stored credential', () => {
  it('cannot be edited, except for being switched on or off: a correction is a delete and a new one', async () => {
    const c = await add();
    await expect(
      sql`update stp.zai_credential set name = 'renamed' where credential_id = ${c.credentialId}`.execute(
        db,
      ),
    ).rejects.toThrow(/cannot be changed/);
    await expect(
      sql`update stp.zai_credential set client_secret_enc = client_id_enc where credential_id = ${c.credentialId}`.execute(
        db,
      ),
    ).rejects.toThrow(/cannot be changed/);
    await expect(
      sql`update stp.zai_credential set token_url = 'https://elsewhere.example/tokens' where credential_id = ${c.credentialId}`.execute(
        db,
      ),
    ).rejects.toThrow(/cannot be changed/);
  });

  it('cannot be deleted behind the audit log’s back: a delete with no audit event is refused', async () => {
    const c = await add();
    await expect(
      sql`delete from stp.zai_credential where credential_id = ${c.credentialId}`.execute(db),
    ).rejects.toThrow(/no audit event/);
    expect(await credentialExists(c.credentialId)).toBe(true);
  });

  it('cannot be emptied out with TRUNCATE', async () => {
    await expect(sql`truncate stp.zai_credential`.execute(db)).rejects.toThrow();
  });

  it('refuses two switched on at the database level too', async () => {
    const a = await add({ enable: true });
    const b = await add();
    await expect(
      sql`update stp.zai_credential set enabled = true, enabled_at = now(), enabled_by = ${DEV_ADMIN_ID}::uuid
          where credential_id = ${b.credentialId}`.execute(db),
    ).rejects.toThrow(/ux_zai_credential_one_enabled|duplicate key/);
    expect(await enabledOnes()).toBe(1);
    expect(a.credentialId).toBeTruthy();
  });
});

describe('deleting a credential', () => {
  const del = (id: string, cookie = admin) =>
    request(server)
      .delete(`/api/v1/zai/credentials/${id}`)
      .set('Cookie', cookie)
      .set('x-requested-with', 'XMLHttpRequest');

  it('removes it for good and answers with the list without it', async () => {
    const c = await add();
    const res = await del(c.credentialId).expect(200);
    const after = res.body as Listing;
    expect(after.credentials.some((x) => x.credentialId === c.credentialId)).toBe(false);
    expect(await credentialExists(c.credentialId)).toBe(false);
  });

  it('leaves the others alone, including the one in use', async () => {
    const inUse = await add({ enable: true });
    const other = await add();
    const doomed = await add();
    await del(doomed.credentialId).expect(200);
    const after = await current();
    expect(after.inUse.credentialId).toBe(inUse.credentialId);
    expect(after.credentials.some((x) => x.credentialId === other.credentialId)).toBe(true);
    expect(await enabledOnes()).toBe(1);
  });

  it('can delete the one in use: then nothing is in use and Zai cannot be connected', async () => {
    const c = await add({ enable: true });
    await del(c.credentialId).expect(200);
    const after = await current();
    expect(after.inUse).toMatchObject({ source: 'NONE', credentialId: null });
    expect(await enabledOnes()).toBe(0);
    const lookup = await app.get(ZaiClientSource).current();
    expect(lookup).toMatchObject({ client: null, origin: { source: 'NONE' } });
    const status = await request(server)
      .get('/api/v1/zai/connection')
      .set('Cookie', admin)
      .expect(200);
    expect(status.body).toMatchObject({ configured: false, source: 'NONE' });
  });

  it('frees the name, so the credential can be added again with the right values', async () => {
    const name = uniqueId('Retype');
    const wrong = await add({ name, clientSecret: 'a-mistyped-secret' });
    await del(wrong.credentialId).expect(200);
    const again = await add({ name });
    expect(again.credentialId).not.toBe(wrong.credentialId);
    expect(again.name).toBe(name);
  });

  it('is audited as RECORD_DELETED with what was deleted and whether it was in use, and no secret', async () => {
    const c = await add({ enable: true });
    await del(c.credentialId).expect(200);
    const { rows } = await sql<{
      before_data: { name: string; credentialsSet: boolean } | null;
      detail: { wasInUse: boolean };
    }>`select before_data, detail from audit.event_log
        where object_id = ${c.credentialId} and event_type = 'RECORD_DELETED'`.execute(db);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.before_data).toMatchObject({ name: c.name, credentialsSet: true });
    expect(rows[0]?.detail).toMatchObject({ wasInUse: true });
    expect(JSON.stringify(rows)).not.toMatch(new RegExp(SECRETS.join('|')));
  });

  it('answers 404 for one that does not exist or was already deleted, and 400 for a bad id', async () => {
    const c = await add();
    await del(c.credentialId).expect(200);
    await del(c.credentialId).expect(404);
    await del('not-an-id').expect(400);
  });

  it('is refused to someone without channel management, and to someone not signed in', async () => {
    const c = await add();
    await del(c.credentialId, operator).expect(403);
    await request(server)
      .delete(`/api/v1/zai/credentials/${c.credentialId}`)
      .set('x-requested-with', 'XMLHttpRequest')
      .expect(401);
    expect(await credentialExists(c.credentialId)).toBe(true);
  });

  it('two people deleting the same credential at once: one succeeds, the other gets 404', async () => {
    const c = await add();
    const results = await Promise.all([del(c.credentialId), del(c.credentialId)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 404]);
  });
});

describe('testing the connection with a credential', () => {
  const ZAI_HOST = 'https://zai-test.example';
  type Step = { ok: boolean; ran: boolean; reason: string | null };
  type Check = { ok: boolean; reason: string | null; service: Step; credentials: Step };
  const seen: { url: string; auth: string | null }[] = [];

  /** Answers Zai's addresses with what the test says; every other request goes where it was going. */
  function stubZai(handler: (url: string) => Response | Promise<Response>) {
    const real = globalThis.fetch;
    seen.length = 0;
    jest.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (!url.startsWith(ZAI_HOST)) return real(input, init);
      seen.push({ url, auth: new Headers(init?.headers).get('authorization') });
      return handler(url);
    });
  }
  afterEach(() => jest.restoreAllMocks());

  const run = async (over: Record<string, unknown> = {}): Promise<{ id: string; check: Check }> => {
    const c = await add({ tokenUrl: `${ZAI_HOST}/tokens`, ...over });
    const res = await post(`/api/v1/zai/credentials/${c.credentialId}/test`).expect(200);
    return { id: c.credentialId, check: res.body as Check };
  };
  const healthy = () => Response.json({ status: 'healthy' });
  const token = () => Response.json({ access_token: ISSUED_TOKEN, expires_in: 3600 });

  it('passes when /status is healthy and the token is issued; /status is on the token host, with no token', async () => {
    stubZai((url) => (url.endsWith('/status') ? healthy() : token()));
    const { check } = await run();
    expect(check).toMatchObject({
      ok: true,
      reason: null,
      service: { ok: true, ran: true },
      credentials: { ok: true, ran: true },
    });
    const status = seen.find((r) => r.url.endsWith('/status'));
    expect(status).toEqual({ url: `${ZAI_HOST}/status`, auth: null });
  });

  it('reports a refused credential on its own line while the service is healthy', async () => {
    stubZai((url) => (url.endsWith('/status') ? healthy() : Response.json({}, { status: 401 })));
    const { check } = await run();
    expect(check.ok).toBe(false);
    expect(check.service).toMatchObject({ ok: true });
    expect(check.credentials).toMatchObject({ ok: false, ran: true });
    expect(check.credentials.reason).toContain('401');
    expect(check.reason).toMatch(/Credentials/);
    expect(check.reason).not.toMatch(/Zai service/);
  });

  it('reports an unhealthy service and still tries the credentials', async () => {
    stubZai((url) => (url.endsWith('/status') ? Response.json({}, { status: 503 }) : token()));
    const { check } = await run();
    expect(check.ok).toBe(false);
    expect(check.service).toMatchObject({ ok: false, ran: true });
    expect(check.service.reason).toContain('503');
    expect(check.credentials).toMatchObject({ ok: true, ran: true });
    expect(check.reason).toMatch(/Zai service \(\/status\)/);
  });

  it('treats a 200 that does not say healthy as a failure', async () => {
    stubZai((url) => (url.endsWith('/status') ? Response.json({ status: 'degraded' }) : token()));
    const { check } = await run();
    expect(check.service.ok).toBe(false);
    expect(check.ok).toBe(false);
  });

  it('skips the token request when nothing answers at all', async () => {
    stubZai(() => {
      throw new Error('socket hang up');
    });
    const { check } = await run();
    expect(check.ok).toBe(false);
    expect(check.service).toMatchObject({ ok: false, ran: true });
    expect(check.credentials).toMatchObject({ ok: false, ran: false });
    expect(seen.map((r) => r.url)).toEqual([`${ZAI_HOST}/status`]);
  });

  it('never returns a secret or a token, and audits both checks as ZAI_CALLED without them', async () => {
    stubZai((url) => (url.endsWith('/status') ? healthy() : Response.json({}, { status: 401 })));
    const { id, check } = await run();
    expect(JSON.stringify(check)).not.toMatch(new RegExp([...SECRETS, ISSUED_TOKEN].join('|')));
    const { rows } = await sql<{ detail: Record<string, unknown>; outcome: string }>`
      select detail, outcome from audit.event_log
       where object_id = ${id} and event_type = 'ZAI_CALLED'`.execute(db);
    expect(rows[0]?.outcome).toBe('FAILED');
    expect(rows[0]?.detail).toMatchObject({
      purpose: 'connection check',
      ok: false,
      service: { ok: true },
      credentials: { ok: false, ran: true },
    });
    expect(JSON.stringify(rows)).not.toMatch(new RegExp(SECRETS.join('|')));
  });

  it('can check a credential that is not the one in use', async () => {
    stubZai((url) => (url.endsWith('/status') ? healthy() : token()));
    await add({ enable: true });
    const { check } = await run();
    expect(check.ok).toBe(true);
  });

  it('answers 404 for a credential that does not exist', async () => {
    await post('/api/v1/zai/credentials/00000000-0000-7000-8000-000000000000/test').expect(404);
  });
});

describe('the Zai client the system uses', () => {
  it('follows the credential that is switched on, and is rebuilt only when that changes', async () => {
    const source = app.get(ZaiClientSource);
    const a = await add({
      enable: true,
      name: uniqueId('UseA'),
      coreApiUrl: 'https://a.core.example',
    });
    const first = await source.current();
    expect(first.origin).toMatchObject({ source: 'DATABASE', credentialId: a.credentialId });
    expect(first.hosts).toMatchObject({ coreApiUrl: 'https://a.core.example' });
    const again = await source.current();
    expect(again.client).toBe(first.client);

    const b = await add({
      enable: true,
      name: uniqueId('UseB'),
      coreApiUrl: 'https://b.core.example',
    });
    const second = await source.current();
    expect(second.origin).toMatchObject({ credentialId: b.credentialId });
    expect(second.hosts).toMatchObject({ coreApiUrl: 'https://b.core.example' });
    expect(second.client).not.toBe(first.client);
  });

  it('shows the connection in use on the status endpoint, with no secret', async () => {
    const c = await add({ enable: true, environment: 'PRODUCTION' });
    const res = await request(server)
      .get('/api/v1/zai/connection')
      .set('Cookie', admin)
      .expect(200);
    expect(res.body).toMatchObject({
      configured: true,
      source: 'DATABASE',
      credentialName: c.name,
      environment: 'PRODUCTION',
    });
    for (const secret of SECRETS) expect(JSON.stringify(res.body)).not.toContain(secret);
  });
});
