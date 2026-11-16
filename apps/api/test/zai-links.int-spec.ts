import { randomBytes } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ZaiApiError, type ZaiClient } from '@stp/zai-client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/main';
import { AuthService } from '../src/modules/auth/auth.service';
import { ZaiClientSource } from '../src/modules/zai/zai.module';
import {
  createTestCustomer,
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
 * Which Zai user belongs to which customer, through the real application and a Zai stand-in.
 *
 * What the pages promise: a customer has one Zai user per environment and a Zai user belongs to one
 * customer; the pay-in details (BSB, account number) are only shown, and a virtual account only
 * created, for a user Zai has approved and is not holding; unlinking forgets and touches nothing on
 * Zai; every change is audited.
 */
const PASSWORD = 'a-long-enough-dev-password';
const db = testDatabase();
let app: INestApplication;
let server: Parameters<typeof request>[0];
let admin = '';
let operator = '';

/** A Zai stand-in: users, wallets and virtual accounts held in memory. */
interface FakeUser {
  id: string;
  first_name: string;
  last_name: string;
  email: string;
  verification_state: string;
  held_state: boolean;
}
interface FakeVa {
  id: string;
  routing_number: string;
  account_number: string;
  currency: string;
  wallet_account_id: string;
  status: string;
}
const zaiUsers = new Map<string, FakeUser>();
const zaiWallets = new Map<string, string[]>(); // user id -> wallet ids
const zaiVas = new Map<string, FakeVa>(); // wallet id -> virtual account
const calls: string[] = [];
let environment: 'PRODUCTION' | 'PRELIVE' | null = 'PRELIVE';

function fakeClient(): ZaiClient {
  const user = (id: string) => {
    const u = zaiUsers.get(id);
    if (!u) throw new ZaiApiError(404, 'GET', `/users/${id}`, 'not found');
    return u;
  };
  return {
    users: {
      create: async (input: Record<string, string>) => {
        calls.push('users.create');
        if (zaiUsers.has(input.id as string)) {
          throw new ZaiApiError(422, 'POST', '/users', { id: ['has already been taken'] });
        }
        const u: FakeUser = {
          id: input.id as string,
          first_name: input.first_name as string,
          last_name: input.last_name as string,
          email: input.email as string,
          verification_state: 'approved',
          held_state: false,
        };
        zaiUsers.set(u.id, u);
        zaiWallets.set(u.id, [`w-${u.id}`]);
        return { users: u };
      },
      show: async (id: string) => ({ users: user(id) }),
      walletAccounts: async (id: string) => {
        user(id);
        const wallets = (zaiWallets.get(id) ?? []).map((w) => ({
          id: w,
          currency: 'AUD',
          balance: 1500,
        }));
        return { wallet_accounts: wallets.length === 1 ? wallets[0] : wallets };
      },
    },
    walletAccounts: {
      bpayDetails: async (wallet: string) => ({
        wallet_accounts: {
          id: wallet,
          bpay_details: { biller_code: '230680', reference: '99887766554', currency: 'AUD' },
        },
      }),
    },
    virtualAccounts: {
      listForWallet: async (wallet: string) => ({
        virtual_accounts: zaiVas.has(wallet) ? [zaiVas.get(wallet)] : [],
      }),
      show: async (id: string) => {
        const found = [...zaiVas.values()].find((v) => v.id === id);
        if (!found) throw new ZaiApiError(404, 'GET', `/virtual_accounts/${id}`, 'not found');
        return found;
      },
      create: async (wallet: string) => {
        calls.push('virtualAccounts.create');
        const va: FakeVa = {
          id: `va-${wallet}`,
          routing_number: '803320',
          account_number: '123456789',
          currency: 'AUD',
          wallet_account_id: wallet,
          status: 'pending_activation',
        };
        zaiVas.set(wallet, va);
        return va;
      },
    },
  } as unknown as ZaiClient;
}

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
  await auth.setPassword(DEV_ADMIN_ID, PASSWORD, uniqueId('zai-link-setup'));
  await auth.setPassword(DEV_OPERATOR_ID, PASSWORD, uniqueId('zai-link-setup'));
  admin = await signIn('mia');
  operator = await signIn('lena');
  jest.spyOn(app.get(ZaiClientSource), 'current').mockImplementation(async () =>
    environment === null
      ? { client: null, origin: { source: 'NONE' }, hosts: null, problem: null }
      : {
          client: fakeClient(),
          origin: { source: 'DATABASE', credentialId: 'c1', name: 'Test credential', environment },
          hosts: null,
          problem: null,
        },
  );
});

beforeEach(() => {
  calls.length = 0;
  environment = 'PRELIVE';
});

afterAll(async () => {
  jest.restoreAllMocks();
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

const get = (path: string, cookie = admin) => request(server).get(path).set('Cookie', cookie);
const send = (method: 'post' | 'delete', path: string, body?: object, cookie = admin) => {
  const agent = request(server);
  const call = method === 'post' ? agent.post(path) : agent.delete(path);
  return call
    .set('Cookie', cookie)
    .set('x-requested-with', 'XMLHttpRequest')
    .send(body ?? {});
};

interface Link {
  linkId: string;
  customerId: string;
  zaiUserId: string;
  origin: string;
  verificationState: string | null;
  canReceive: boolean;
  receiveBlockedReason: string | null;
  walletAccountId: string | null;
  virtualAccount: {
    id: string;
    status: string;
    bsb: string | null;
    accountNumber: string | null;
  } | null;
  canCreateVirtualAccount: boolean;
  bpay: { billerCode: string | null; crn: string | null } | null;
}

const person = { email: 'ada@example.com', firstName: 'Ada', lastName: 'Lovelace' };

async function newCustomer() {
  return (await createTestCustomer()).customerId;
}

/** A Zai user that exists only on Zai, as if made in Zai's own console. */
function existingZaiUser(over: Partial<FakeUser> = {}, wallets = 1): FakeUser {
  const id = uniqueId('zai-existing');
  const u: FakeUser = {
    id,
    first_name: 'Grace',
    last_name: 'Hopper',
    email: 'grace@example.com',
    verification_state: 'approved',
    held_state: false,
    ...over,
  };
  zaiUsers.set(id, u);
  zaiWallets.set(
    id,
    Array.from({ length: wallets }, (_, i) => `w-${id}-${i}`),
  );
  return u;
}

const eventsFor = async (linkId: string) =>
  (
    await db
      .selectFrom('audit.event_log')
      .select(['event_type'])
      .where('object_table', '=', 'stp.zai_customer_link')
      .where('object_id', '=', linkId)
      .execute()
  ).map((e) => e.event_type);

describe('who may use it', () => {
  it('is for administrators', async () => {
    await get('/api/v1/zai/users', operator).expect(403);
    await send(
      'post',
      '/api/v1/zai/users',
      { customerId: await newCustomer(), ...person },
      operator,
    ).expect(403);
  });
});

describe('with no credential switched on', () => {
  it('lists nothing and refuses to create', async () => {
    environment = null;
    const listing = (await get('/api/v1/zai/users').expect(200)).body as {
      connected: boolean;
      links: unknown[];
    };
    expect(listing).toMatchObject({ connected: false, links: [] });
    const res = await send('post', '/api/v1/zai/users', {
      customerId: await newCustomer(),
      ...person,
    }).expect(409);
    expect(res.body.code).toBe('ZAI_NOT_CONNECTED');
  });
});

describe('creating a Zai user for a customer', () => {
  it('creates the user, records the wallet and audits it', async () => {
    const customerId = await newCustomer();
    const link = (await send('post', '/api/v1/zai/users', { customerId, ...person }).expect(201))
      .body as Link;
    expect(link).toMatchObject({
      customerId,
      zaiUserId: `stp-cust-${customerId}`,
      origin: 'CREATED',
      verificationState: 'approved',
      canReceive: true,
      walletAccountId: `w-stp-cust-${customerId}`,
      virtualAccount: null,
      canCreateVirtualAccount: true,
      bpay: { billerCode: '230680', crn: '99887766554' },
    });
    expect(await eventsFor(link.linkId)).toEqual(
      expect.arrayContaining(['RECORD_CREATED', 'ZAI_CALLED']),
    );
    const listed = (await get('/api/v1/zai/users').expect(200)).body as { links: Link[] };
    expect(listed.links.some((l) => l.linkId === link.linkId)).toBe(true);
  });

  it('refuses a second Zai user for the same customer', async () => {
    const customerId = await newCustomer();
    await send('post', '/api/v1/zai/users', { customerId, ...person }).expect(201);
    calls.length = 0;
    const again = await send('post', '/api/v1/zai/users', { customerId, ...person }).expect(409);
    expect(again.body.code).toBe('CUSTOMER_ALREADY_LINKED');
    expect(calls).not.toContain('users.create');
  });

  it('picks up the user an earlier try already created at Zai', async () => {
    const customerId = await newCustomer();
    zaiUsers.set(`stp-cust-${customerId}`, {
      id: `stp-cust-${customerId}`,
      first_name: 'Ada',
      last_name: 'Lovelace',
      email: 'ada@example.com',
      verification_state: 'approved',
      held_state: false,
    });
    zaiWallets.set(`stp-cust-${customerId}`, [`w-stp-cust-${customerId}`]);
    const link = (await send('post', '/api/v1/zai/users', { customerId, ...person }).expect(201))
      .body as Link;
    expect(link.zaiUserId).toBe(`stp-cust-${customerId}`);
  });

  it('refuses a customer that is not active, and one that does not exist', async () => {
    const { customerId } = await createTestCustomer({ status: 'SUSPENDED' });
    expect(
      (await send('post', '/api/v1/zai/users', { customerId, ...person }).expect(409)).body.code,
    ).toBe('CUSTOMER_NOT_ACTIVE');
    const missing = '00000000-0000-4000-8000-000000000999';
    await send('post', '/api/v1/zai/users', { customerId: missing, ...person }).expect(404);
  });

  it('asks for the fields Zai requires', async () => {
    await send('post', '/api/v1/zai/users', {
      customerId: await newCustomer(),
      email: 'not-an-email',
      firstName: 'A',
      lastName: 'B',
    }).expect(400);
  });
});

describe('the approved-before-receiving rule', () => {
  async function linked(over: Partial<FakeUser>) {
    const u = existingZaiUser(over);
    const customerId = await newCustomer();
    const link = (
      await send('post', '/api/v1/zai/users/link', { customerId, zaiUserId: u.id }).expect(201)
    ).body as Link;
    return { u, link, customerId };
  }

  it('creates the virtual account of an approved user, and shows it once created', async () => {
    const { link } = await linked({});
    expect(link.canCreateVirtualAccount).toBe(true);
    const made = (
      await send('post', `/api/v1/zai/users/${link.linkId}/virtual-account`).expect(200)
    ).body as Link;
    expect(made.virtualAccount).toMatchObject({
      status: 'pending_activation',
      bsb: '803320',
      accountNumber: '123456789',
    });
    expect(made.canCreateVirtualAccount).toBe(false);
    expect(await eventsFor(link.linkId)).toEqual(expect.arrayContaining(['RECORD_UPDATED']));
  });

  it.each([
    ['pending', false],
    ['pending_check', false],
    ['approved_kyc_check', false],
    ['approved', true],
  ])('refuses to create one for a user that is %s (held: %s)', async (state, held) => {
    const { link } = await linked({ verification_state: state, held_state: held });
    expect(link.canReceive).toBe(false);
    expect(link.canCreateVirtualAccount).toBe(false);
    const res = await send('post', `/api/v1/zai/users/${link.linkId}/virtual-account`).expect(409);
    expect(res.body.code).toBe('ZAI_USER_NOT_APPROVED');
    expect(calls).not.toContain('virtualAccounts.create');
  });

  it('reads the state from Zai at that moment, not from the stored copy', async () => {
    const { u, link } = await linked({});
    expect(link.canReceive).toBe(true); // stored copy says approved
    u.held_state = true; // Zai puts the user on hold afterwards
    const res = await send('post', `/api/v1/zai/users/${link.linkId}/virtual-account`).expect(409);
    expect(res.body.code).toBe('ZAI_USER_NOT_APPROVED');
    expect(calls).not.toContain('virtualAccounts.create');
  });

  it('hides the account numbers of a user that is not approved', async () => {
    const u = existingZaiUser({ verification_state: 'pending_check' });
    zaiVas.set(`w-${u.id}-0`, {
      id: 'va-x',
      routing_number: '803320',
      account_number: '555555555',
      currency: 'AUD',
      wallet_account_id: `w-${u.id}-0`,
      status: 'active',
    });
    const customerId = await newCustomer();
    const link = (
      await send('post', '/api/v1/zai/users/link', { customerId, zaiUserId: u.id }).expect(201)
    ).body as Link;
    expect(link.virtualAccount).toEqual({
      id: 'va-x',
      status: 'active',
      bsb: null,
      accountNumber: null,
    });
    expect(link.bpay).toBeNull();
    const listed = (await get('/api/v1/zai/users').expect(200)).body as { links: Link[] };
    const row = listed.links.find((l) => l.linkId === link.linkId);
    expect(JSON.stringify(row)).not.toContain('99887766554');
    expect(JSON.stringify(row)).not.toContain('555555555');
    const detail = (await get(`/api/v1/zai/users/${link.linkId}`).expect(200)).body;
    expect(JSON.stringify(detail)).not.toContain('555555555');
    expect(detail.bpay).toBeNull();
    expect(detail.bpayNote).toMatch(/not approved/i);
  });

  it('a refresh that finds the user approved opens the account numbers', async () => {
    const u = existingZaiUser({ verification_state: 'pending' });
    zaiVas.set(`w-${u.id}-0`, {
      id: 'va-y',
      routing_number: '803320',
      account_number: '444444444',
      currency: 'AUD',
      wallet_account_id: `w-${u.id}-0`,
      status: 'active',
    });
    const customerId = await newCustomer();
    const link = (
      await send('post', '/api/v1/zai/users/link', { customerId, zaiUserId: u.id }).expect(201)
    ).body as Link;
    expect(link.virtualAccount?.accountNumber).toBeNull();
    expect(link.bpay).toBeNull();
    u.verification_state = 'approved';
    const refreshed = (await send('post', `/api/v1/zai/users/${link.linkId}/refresh`).expect(200))
      .body as Link;
    expect(refreshed).toMatchObject({ canReceive: true, verificationState: 'approved' });
    expect(refreshed.virtualAccount).toMatchObject({ bsb: '803320', accountNumber: '444444444' });
    expect(refreshed.bpay).toEqual({ billerCode: '230680', crn: '99887766554' });
  });
});

describe('linking a Zai user that already exists', () => {
  it('previews the user, its wallet and how many deposits already name the wallet', async () => {
    const u = existingZaiUser();
    const walletId = `w-${u.id}-0`;
    const customerId = await newCustomer();
    const preview = (
      await send('post', '/api/v1/zai/users/lookup', { customerId, zaiUserId: u.id }).expect(200)
    ).body;
    expect(preview).toMatchObject({
      user: {
        id: u.id,
        name: 'Grace Hopper',
        email: 'grace@example.com',
        verificationState: 'approved',
      },
      canReceive: true,
      alreadyLinkedTo: null,
      customerAlreadyLinked: false,
    });
    expect(preview.wallets).toEqual([
      expect.objectContaining({ id: walletId, depositsReceived: 0, balance: 1500 }),
    ]);
    expect(
      await db
        .selectFrom('stp.zai_customer_link')
        .select('link_id')
        .where('zai_user_id', '=', u.id)
        .execute(),
    ).toHaveLength(0);
  });

  it('records the wallet and the virtual account the user already has', async () => {
    const u = existingZaiUser();
    const walletId = `w-${u.id}-0`;
    zaiVas.set(walletId, {
      id: 'va-z',
      routing_number: '803320',
      account_number: '222222222',
      currency: 'AUD',
      wallet_account_id: walletId,
      status: 'active',
    });
    const link = (
      await send('post', '/api/v1/zai/users/link', {
        customerId: await newCustomer(),
        zaiUserId: u.id,
      }).expect(201)
    ).body as Link;
    expect(link).toMatchObject({
      origin: 'LINKED',
      walletAccountId: walletId,
      canCreateVirtualAccount: false,
    });
    expect(link.virtualAccount).toMatchObject({ id: 'va-z', accountNumber: '222222222' });
  });

  it('refuses a Zai user that belongs to another customer, and says whose', async () => {
    const u = existingZaiUser();
    const first = await newCustomer();
    await send('post', '/api/v1/zai/users/link', { customerId: first, zaiUserId: u.id }).expect(
      201,
    );
    const second = await newCustomer();
    const res = await send('post', '/api/v1/zai/users/link', {
      customerId: second,
      zaiUserId: u.id,
    }).expect(409);
    expect(res.body.code).toBe('ZAI_USER_ALREADY_LINKED');
    const preview = (
      await send('post', '/api/v1/zai/users/lookup', {
        customerId: second,
        zaiUserId: u.id,
      }).expect(200)
    ).body;
    expect(preview.alreadyLinkedTo).toMatchObject({ customerId: first });
  });

  it('refuses a customer that already has a Zai user', async () => {
    const customerId = await newCustomer();
    await send('post', '/api/v1/zai/users/link', {
      customerId,
      zaiUserId: existingZaiUser().id,
    }).expect(201);
    const other = existingZaiUser();
    const res = await send('post', '/api/v1/zai/users/link', {
      customerId,
      zaiUserId: other.id,
    }).expect(409);
    expect(res.body.code).toBe('CUSTOMER_ALREADY_LINKED');
    const preview = (
      await send('post', '/api/v1/zai/users/lookup', { customerId, zaiUserId: other.id }).expect(
        200,
      )
    ).body;
    expect(preview.customerAlreadyLinked).toBe(true);
  });

  it('will not guess between wallets, and takes the one it is told', async () => {
    const u = existingZaiUser({}, 2);
    const customerId = await newCustomer();
    const res = await send('post', '/api/v1/zai/users/link', {
      customerId,
      zaiUserId: u.id,
    }).expect(422);
    expect(res.body.code).toBe('ZAI_WALLET_CHOICE_REQUIRED');
    await send('post', '/api/v1/zai/users/link', {
      customerId,
      zaiUserId: u.id,
      walletAccountId: 'not-theirs',
    }).expect(422);
    const link = (
      await send('post', '/api/v1/zai/users/link', {
        customerId,
        zaiUserId: u.id,
        walletAccountId: `w-${u.id}-1`,
      }).expect(201)
    ).body as Link;
    expect(link.walletAccountId).toBe(`w-${u.id}-1`);
  });

  it('says so when Zai has no such user', async () => {
    const res = await send('post', '/api/v1/zai/users/lookup', {
      customerId: await newCustomer(),
      zaiUserId: 'nobody-here',
    }).expect(404);
    expect(res.body.code).toBe('ZAI_USER_NOT_FOUND');
  });
});

describe('environments', () => {
  it('shows one environment at a time and will not work on the other', async () => {
    const customerId = await newCustomer();
    const link = (await send('post', '/api/v1/zai/users', { customerId, ...person }).expect(201))
      .body as Link;

    environment = 'PRODUCTION';
    const production = (await get('/api/v1/zai/users').expect(200)).body as {
      environment: string;
      links: Link[];
    };
    expect(production.environment).toBe('PRODUCTION');
    expect(production.links.some((l) => l.linkId === link.linkId)).toBe(false);
    const res = await send('post', `/api/v1/zai/users/${link.linkId}/refresh`).expect(409);
    expect(res.body.code).toBe('ZAI_ENVIRONMENT_MISMATCH');

    // The same customer can have a production user of its own.
    await send('post', '/api/v1/zai/users', { customerId, ...person }).expect(201);
  });
});

describe('unlinking', () => {
  it('forgets the link, touches nothing at Zai, and is audited', async () => {
    const customerId = await newCustomer();
    const link = (await send('post', '/api/v1/zai/users', { customerId, ...person }).expect(201))
      .body as Link;
    calls.length = 0;
    await send('delete', `/api/v1/zai/users/${link.linkId}`).expect(200);
    expect(calls).toEqual([]);
    expect(zaiUsers.has(link.zaiUserId)).toBe(true);
    expect(await eventsFor(link.linkId)).toContain('RECORD_DELETED');
    await send('delete', `/api/v1/zai/users/${link.linkId}`).expect(404);
    // Free again: the customer can be given a user once more.
    await send('post', '/api/v1/zai/users', { customerId, ...person }).expect(201);
  });
});

describe('the customers offered in the add drawer', () => {
  it('leaves out the ones that already have a Zai user', async () => {
    const withUser = (await createTestCustomer({ name: 'Offered Already Linked Pty' })).customerId;
    const without = (await createTestCustomer({ name: 'Offered Not Yet Linked Pty' })).customerId;
    await send('post', '/api/v1/zai/users', { customerId: withUser, ...person }).expect(201);
    const res = (await get('/api/v1/zai/users/customers?search=Offered').expect(200)).body as {
      customers: { customerId: string }[];
    };
    const ids = res.customers.map((c) => c.customerId);
    expect(ids).toContain(without);
    expect(ids).not.toContain(withUser);
  });
});
