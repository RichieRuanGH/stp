import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/main';
import { AuthService } from '../src/modules/auth/auth.service';
import {
  createTestCustomer,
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
let operator = '';
let viewer = '';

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

  const auth = app.get(AuthService);
  await auth.setPassword(DEV_OPERATOR_ID, PASSWORD, uniqueId('cust-setup'));
  await auth.setPassword(v.userId, PASSWORD, uniqueId('cust-setup'));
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

const post = (body: object, cookie = operator) =>
  request(server)
    .post('/api/v1/customers')
    .set('Cookie', cookie)
    .set('x-requested-with', 'XMLHttpRequest')
    .send(body);

const patch = (id: string, body: object, cookie = operator) =>
  request(server)
    .patch(`/api/v1/customers/${id}`)
    .set('Cookie', cookie)
    .set('x-requested-with', 'XMLHttpRequest')
    .send(body);

const counts = (query = '', cookie = operator) =>
  request(server).get(`/api/v1/customers/counts${query}`).set('Cookie', cookie);

const newCustomer = (over: Record<string, unknown> = {}) => ({
  name: `Harbour Lane ${uniqueId('c').slice(0, 12)}`,
  ledgerProvider: 'INTDIGI11',
  ledgerCptyOrg: 'ROOROO',
  ledgerCptyAccount: uniqueId('le'),
  ...over,
});

describe('The RooRooEx account of a customer', () => {
  it('can be corrected while no deposit has been matched to the customer', async () => {
    const created = await post(newCustomer()).expect(201);
    // Unique per run: the test database keeps what earlier runs wrote, and an account is unique.
    const corrected = uniqueId('le-corrected');
    const res = await patch(created.body.customerId, { ledgerCptyAccount: corrected }).expect(200);
    expect(res.body.ledgerCptyAccount).toBe(corrected);
    // The other two parts are kept: the account is changed as a whole.
    expect(res.body.ledgerCptyOrg).toBe(created.body.ledgerCptyOrg);
  });

  it('can be given to a customer from before accounts existed, all three together', async () => {
    const legacy = await createTestCustomer({ withoutLedger: true });
    const res = await patch(legacy.customerId, {
      ledgerProvider: 'INTDIGI11',
      ledgerCptyOrg: 'ROOROO',
      ledgerCptyAccount: uniqueId('le-legacy'),
    }).expect(200);
    expect(res.body.ledgerProvider).toBe('INTDIGI11');
  });

  it('cannot be completed one part at a time for a customer that has none', async () => {
    const legacy = await createTestCustomer({ withoutLedger: true });
    const res = await patch(legacy.customerId, { ledgerCptyAccount: 'ONLY_ONE' }).expect(400);
    expect(res.body.code).toBe('VALIDATION_FAILED');
  });
});

describe('GET /customers/ledger-defaults', () => {
  it('offers our own organisation as the provider, for the new-customer form', async () => {
    const res = await request(server)
      .get('/api/v1/customers/ledger-defaults')
      .set('Cookie', operator)
      .expect(200);
    // The login organisation saved on the RooRooEx page, or null before it has been set up.
    expect(res.body).toHaveProperty('provider');
    expect(res.body.provider === null || typeof res.body.provider === 'string').toBe(true);
  });
});

describe('POST /customers', () => {
  it('creates a customer and returns it', async () => {
    const body = newCustomer({ note: 'onboarded 2026-10' });
    const res = await post(body).expect(201);

    expect(res.body).toMatchObject({
      name: body.name,
      ledgerProvider: 'INTDIGI11',
      ledgerCptyOrg: 'ROOROO',
      ledgerCptyAccount: body.ledgerCptyAccount,
      status: 'ACTIVE',
      note: 'onboarded 2026-10',
    });
    expect(res.body.customerId).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('writes the change log and the audit event the database insists on', async () => {
    /**
     * `customer.require_change_log` and `audit.require_event` are both deferred: a customer
     * written without either is accepted statement by statement and refused at COMMIT. They
     * are not bookkeeping added afterwards — they are part of the write.
     */
    const res = await post(newCustomer()).expect(201);
    const id = res.body.customerId as string;

    const log = await db
      .selectFrom('customer.change_log')
      .select(['operation', 'operator_id', 'entry_id', 'after_data'])
      .where('customer_id', '=', id)
      .execute();
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ operation: 'CREATE', operator_id: DEV_OPERATOR_ID });
    // entry_id is null on a customer change; it names a whitelist entry when there is one.
    expect(log[0]?.entry_id).toBeNull();

    const events = await db
      .selectFrom('audit.event_log')
      .select(['event_type', 'actor_user_id'])
      .where('object_table', '=', 'customer.customer')
      .where('object_id', '=', id)
      .execute();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      event_type: 'RECORD_CREATED',
      actor_user_id: DEV_OPERATOR_ID,
    });
  });

  it('refuses a ledger that already belongs to someone', async () => {
    /**
     * `ux_customer_ledger`, on provider + organisation + legal entity. Two customers sharing an
     * account would both be credited to it, and the deposit list would show the money going to a
     * customer who never received it.
     */
    const ledgerCptyAccount = uniqueId('le-shared');
    await post(newCustomer({ ledgerCptyAccount })).expect(201);

    const res = await post(newCustomer({ ledgerCptyAccount })).expect(409);
    expect(res.body.code).toBe('DUPLICATE_LEDGER');
    expect(res.body.message).toMatch(/account/i);
  });

  it.each(['ledgerProvider', 'ledgerCptyOrg', 'ledgerCptyAccount'])(
    'refuses a customer without its %s: all three locate it on RooRooEx',
    async (field) => {
      const body = Object.fromEntries(
        Object.entries(newCustomer()).filter(([key]) => key !== field),
      );
      const res = await post(body).expect(400);
      expect(res.body.code).toBe('VALIDATION_FAILED');
    },
  );

  it('refuses a blank name rather than storing one', async () => {
    const res = await post(newCustomer({ name: '   ' })).expect(400);
    expect(res.body.code).toBe('VALIDATION_FAILED');
  });

  it('refuses a field nobody declared', async () => {
    // A body that could set `status` would let a customer be created already suspended, or
    // worse, already active when a future flow means to approve them first.
    await post({ ...newCustomer(), status: 'SUSPENDED' }).expect(400);
  });

  it('refuses someone without CUSTOMER_EDIT', async () => {
    const res = await post(newCustomer(), viewer).expect(403);
    expect(res.body.code).toBe('PERMISSION_DENIED');
  });

  it('refuses a request with no CSRF header', async () => {
    await request(server)
      .post('/api/v1/customers')
      .set('Cookie', operator)
      .send(newCustomer())
      .expect(403);
  });
});

describe('GET /customers', () => {
  it('lists customers, newest first, with the counts a page needs', async () => {
    const body = newCustomer();
    await post(body).expect(201);

    const res = await request(server).get('/api/v1/customers').set('Cookie', operator).expect(200);

    expect(typeof res.body.total).toBe('number');
    expect(res.body.rows[0]).toMatchObject({ name: body.name, status: 'ACTIVE' });
  });

  it('searches by name and by ledger', async () => {
    const body = newCustomer({ name: `Meridian ${uniqueId('m').slice(0, 10)}` });
    await post(body).expect(201);

    for (const term of [body.name, String(body.ledgerCptyAccount)]) {
      const res = await request(server)
        .get(`/api/v1/customers?search=${encodeURIComponent(term)}`)
        .set('Cookie', operator)
        .expect(200);
      expect(res.body.rows.map((r: { name: string }) => r.name)).toContain(body.name);
    }
  });

  it('treats a percent sign in the search as a character, not a wildcard', async () => {
    // The same defect that was in the deposits search: `%` matched everything, which reads as
    // "no filter" and is the most plausible way to be wrong.
    const res = await request(server)
      .get('/api/v1/customers?search=%25')
      .set('Cookie', operator)
      .expect(200);
    expect(res.body.rows).toEqual([]);
  });

  it('lets a viewer read, since CUSTOMER_VIEW is enough', async () => {
    await request(server).get('/api/v1/customers').set('Cookie', viewer).expect(200);
  });

  it('refuses an unauthenticated request', async () => {
    await request(server).get('/api/v1/customers').expect(401);
  });
});

describe('PATCH /customers/:id', () => {
  it('changes the name and keeps a record of what it was', async () => {
    const created = await post(newCustomer({ name: 'Before Rename' })).expect(201);
    const id = created.body.customerId as string;

    const res = await patch(id, { name: 'After Rename' }).expect(200);
    expect(res.body.name).toBe('After Rename');

    const log = await db
      .selectFrom('customer.change_log')
      .select(['operation', 'before_data', 'after_data'])
      .where('customer_id', '=', id)
      .orderBy('change_id')
      .execute();
    expect(log).toHaveLength(2);
    expect(log[1]?.operation).toBe('UPDATE');
    // The point of the log: what it was, not only what it became.
    expect(JSON.stringify(log[1]?.before_data)).toContain('Before Rename');
  });

  it('suspends a customer, which stops the match engine crediting them', async () => {
    // `decideMatch` reports CUSTOMER_SUSPENDED for anything but ACTIVE, so this is the switch
    // an operator uses when a customer must not receive money for now.
    const created = await post(newCustomer()).expect(201);
    const id = created.body.customerId as string;

    const res = await patch(id, { status: 'SUSPENDED' }).expect(200);
    expect(res.body.status).toBe('SUSPENDED');

    const row = await db
      .selectFrom('customer.customer')
      .select('status')
      .where('customer_id', '=', id)
      .executeTakeFirstOrThrow();
    expect(row.status).toBe('SUSPENDED');
  });

  it('refuses a status the dictionary does not have', async () => {
    const created = await post(newCustomer()).expect(201);
    await patch(created.body.customerId as string, { status: 'ON_HOLD' }).expect(400);
  });

  it('reports a customer that does not exist', async () => {
    const res = await patch('00000000-0000-7000-8000-00000000ffff', { name: 'x' }).expect(404);
    expect(res.body.code).toBe('CUSTOMER_NOT_FOUND');
  });

  it('refuses an empty change rather than writing a log row saying nothing', async () => {
    const created = await post(newCustomer()).expect(201);
    const res = await patch(created.body.customerId as string, {}).expect(400);
    expect(res.body.code).toBe('VALIDATION_FAILED');
  });

  it('refuses someone without CUSTOMER_EDIT', async () => {
    const created = await post(newCustomer()).expect(201);
    await patch(created.body.customerId as string, { name: 'x' }, viewer).expect(403);
  });
});

/**
 * The counts behind the status tabs on the customers page.
 *
 * Without them the console counted the rows it happened to be holding, which is one page of at
 * most 50 — so the tabs read as the whole book while showing a slice of it, and a 51st customer
 * made every number quietly wrong.
 */
describe('GET /customers/counts', () => {
  it('counts by status', async () => {
    const tag = uniqueId('cnt').slice(0, 16);
    await post(newCustomer({ name: `Count A ${tag}` })).expect(201);
    const b = await post(newCustomer({ name: `Count B ${tag}` })).expect(201);
    await patch(b.body.customerId as string, { status: 'SUSPENDED' }).expect(200);

    const res = await counts(`?search=${encodeURIComponent(tag)}`).expect(200);
    expect(res.body).toEqual({ ACTIVE: 1, SUSPENDED: 1, CLOSED: 0, DELETED: 0 });
  });

  it('answers with every status present, including the ones at zero', async () => {
    // The page draws a tab per status whether or not anyone is in it. A count map missing
    // CLOSED would render as a blank rather than a zero, which reads as "unknown".
    const res = await counts().expect(200);
    expect(Object.keys(res.body).sort()).toEqual(['ACTIVE', 'CLOSED', 'DELETED', 'SUSPENDED']);
  });

  it('narrows to the same search the list uses, so the tabs agree with the rows', async () => {
    /**
     * The tabs sit beside the search box and refine it. A count that ignored the search would
     * put the whole book's numbers next to a searched list, which reads as "the search did
     * nothing" — and deciding a customer is missing is how an operator ends up creating a
     * duplicate of one that already exists.
     */
    const tag = uniqueId('scoped').slice(0, 16);
    await post(newCustomer({ name: `Scoped ${tag}` })).expect(201);

    const scoped = await counts(`?search=${encodeURIComponent(tag)}`).expect(200);
    const everything = await counts().expect(200);

    expect(scoped.body.ACTIVE).toBe(1);
    expect(everything.body.ACTIVE).toBeGreaterThan(scoped.body.ACTIVE);
  });

  it('treats a percent sign in the search as a character, not a wildcard', async () => {
    const res = await counts('?search=%25').expect(200);
    expect(res.body).toEqual({ ACTIVE: 0, SUSPENDED: 0, CLOSED: 0, DELETED: 0 });
  });

  it('lets a viewer read, since CUSTOMER_VIEW is enough', async () => {
    await counts('', viewer).expect(200);
  });

  it('refuses an unauthenticated request', async () => {
    await request(server).get('/api/v1/customers/counts').expect(401);
  });
});
