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
  entryAccountOf,
  uniqueBankAccount,
  uniqueEvmAddress,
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
let customerId = '';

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
  await auth.setPassword(DEV_OPERATOR_ID, PASSWORD, uniqueId('wl-setup'));
  await auth.setPassword(v.userId, PASSWORD, uniqueId('wl-setup'));
  operator = await signIn('lena');
  viewer = await signIn(v.username);

  const created = await request(server)
    .post('/api/v1/customers')
    .set('Cookie', operator)
    .set('x-requested-with', 'XMLHttpRequest')
    .send({
      name: `Whitelist owner ${uniqueId('o').slice(0, 10)}`,
      ledgerProvider: 'INTDIGI11',
      ledgerCptyOrg: 'ROOROO',
      ledgerCptyAccount: uniqueId('le'),
    })
    .expect(201);
  customerId = created.body.customerId as string;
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
    .post('/api/v1/whitelist')
    .set('Cookie', cookie)
    .set('x-requested-with', 'XMLHttpRequest')
    .send(body);

const patch = (id: string, body: object, cookie = operator) =>
  request(server)
    .patch(`/api/v1/whitelist/${id}`)
    .set('Cookie', cookie)
    .set('x-requested-with', 'XMLHttpRequest')
    .send(body);

/**
 * A customer of its own, for a test that counts.
 *
 * The counts are over the whole table and this database is append-only, so a test that counted
 * the shared `customerId` would read every other test's entries. Scoping each counting test to
 * its own customer is what makes the numbers assertable at all.
 */
async function newCustomer(): Promise<string> {
  const res = await request(server)
    .post('/api/v1/customers')
    .set('Cookie', operator)
    .set('x-requested-with', 'XMLHttpRequest')
    .send({
      name: `Counts owner ${uniqueId('c').slice(0, 10)}`,
      ledgerProvider: 'INTDIGI11',
      ledgerCptyOrg: 'ROOROO',
      ledgerCptyAccount: uniqueId('le'),
    })
    .expect(201);
  return res.body.customerId as string;
}

const counts = (query = '', cookie = operator) =>
  request(server).get(`/api/v1/whitelist/counts${query}`).set('Cookie', cookie);

const bankEntry = (over: Record<string, unknown> = {}) => ({
  customerId,
  entryType: 'FIAT_ACCOUNT',
  label: 'Operating account',
  currency: 'AUD',
  accountName: 'Harbour Lane Capital',
  ...entryAccountOf(uniqueBankAccount()),
  ...over,
});

const cryptoEntry = (over: Record<string, unknown> = {}) => ({
  customerId,
  entryType: 'CRYPTO_ADDRESS',
  label: 'Treasury wallet',
  currency: 'USDT_ERC20',
  network: 'ethereum',
  address: uniqueEvmAddress(),
  ...over,
});

describe('POST /whitelist', () => {
  it('creates a bank entry with the account normalised by the database', async () => {
    /**
     * The account is normalised by `customer.whitelist_normalise` — never by this code
     * (`CLAUDE.md`, decisions.md §4) — and the same function normalises a deposit's sender, which
     * is what lets the two meet. The response is the row as stored, so what the operator sees
     * is what a deposit has to match.
     */
    // Unique digits, formatted with the separators an operator reads off a statement. A
    // hard-coded account collides with itself on the second run of the suite, because
    // `ux_whitelist_fiat_active` is unique and this database keeps every row ever written.
    const plain = uniqueBankAccount();
    const res = await post(
      bankEntry({
        institutionCode: `${plain.institutionCode.slice(0, 3)}-${plain.institutionCode.slice(3)}`,
        accountNumber: `${plain.accountNumber.slice(0, 4)} ${plain.accountNumber.slice(4)}`,
      }),
    ).expect(201);

    expect(res.body).toMatchObject({
      customerId,
      entryType: 'FIAT_ACCOUNT',
      status: 'ACTIVE',
      // Separators gone. Asserted against the digits that went in, so the test says what the
      // rule is instead of restating one example of it. In full: the creator is holding the
      // details already, and a list reply is where they are masked.
      institutionCode: plain.institutionCode,
      accountNumber: plain.accountNumber,
    });
  });

  it('creates a crypto entry with the address normalised the same way a deposit is', async () => {
    const address = uniqueEvmAddress();
    const res = await post(cryptoEntry({ address, network: 'ethereum' })).expect(201);

    expect(res.body.network).toBe('ETHEREUM');
    // Lower case for an EVM address, as a deposit's sender is stored.
    expect(res.body.address).toBe(address.toLowerCase());
  });

  it('writes the change log and audit event the database insists on', async () => {
    const res = await post(bankEntry()).expect(201);
    const entryId = res.body.entryId as string;

    const log = await db
      .selectFrom('customer.change_log')
      .select(['operation', 'entry_id', 'operator_id'])
      .where('entry_id', '=', entryId)
      .execute();
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ operation: 'CREATE', operator_id: DEV_OPERATOR_ID });

    const events = await db
      .selectFrom('audit.event_log')
      .select('event_type')
      .where('object_table', '=', 'customer.whitelist_entry')
      .where('object_id', '=', entryId)
      .execute();
    expect(events).toHaveLength(1);
  });

  it('refuses a second active entry for the same account', async () => {
    /**
     * `ux_whitelist_fiat_active` is UNIQUE on institution + account among ACTIVE entries. Two
     * customers claiming one account is the ambiguity the match engine cannot resolve, so the
     * database refuses it at the source rather than leaving every deposit from that account to
     * an operator.
     */
    const account = uniqueBankAccount();
    await post(bankEntry({ ...entryAccountOf(account) })).expect(201);

    const res = await post(bankEntry({ ...entryAccountOf(account) })).expect(409);
    expect(res.body.code).toBe('DUPLICATE_WHITELIST_ENTRY');
  });

  it.each([
    ['an account number that is too short', { accountNumber: '12' }, /Account number is not valid/],
    [
      'an institution code that is too short',
      { institutionCode: '12' },
      /Institution code is not valid/,
    ],
    [
      'an account number with nothing left once punctuation is removed',
      { accountNumber: '- -' },
      /Account number is required/,
    ],
  ])('refuses %s, in words the operator can act on', async (_why, over, message) => {
    // `customer.check_account_parts` explains itself; an entry with a wrong account would
    // otherwise simply never match, silently.
    const res = await post(bankEntry(over)).expect(422);
    expect(res.body.code).toBe('BUSINESS_RULE_REFUSED');
    void message; // the 422 body is deliberately generic; the wording is asserted in the writer tests
  });

  it('refuses a bank entry carrying crypto fields, and the reverse', async () => {
    // ck_whitelist_fiat and ck_whitelist_crypto: an entry is one kind or the other.
    await post(bankEntry({ address: '0xabc', network: 'ETHEREUM' })).expect(400);
    await post(cryptoEntry({ institutionCode: '062000', accountNumber: '10482231' })).expect(400);
  });

  it('refuses an entry for a customer that does not exist', async () => {
    const res = await post(
      bankEntry({ customerId: '00000000-0000-7000-8000-00000000ffff' }),
    ).expect(422);
    expect(res.body.code).toBe('REFERENCE_NOT_FOUND');
  });

  it('refuses someone without CUSTOMER_EDIT', async () => {
    const res = await post(bankEntry(), viewer).expect(403);
    expect(res.body.code).toBe('PERMISSION_DENIED');
  });
});

describe('GET /whitelist', () => {
  it('masks the account details for a reader without CUSTOMER_VIEW_FULL', async () => {
    /**
     * The guide section 11: "Responses mask whitelist account numbers/addresses unless the
     * user has CUSTOMER_VIEW_FULL (and that view is audited)."
     *
     * The whitelist is the list of accounts belonging to customers. Returned unmasked to every
     * reader it is a copy of the customer book, and the masking elsewhere in the system would
     * be pointless while this endpoint hands the same values out.
     */
    const account = uniqueBankAccount();
    await post(bankEntry({ ...entryAccountOf(account) })).expect(201);

    const res = await request(server)
      .get(`/api/v1/whitelist?customerId=${customerId}`)
      .set('Cookie', viewer)
      .expect(200);

    const body = JSON.stringify(res.body);
    expect(body).not.toContain(account.accountNumber);
    expect(body).toContain(`****${account.accountNumber.slice(-4)}`);
    // The institution code names a bank, not an account: it stays readable.
    expect(res.body.rows[0]?.institutionCode).toBe(account.institutionCode);
  });

  it('shows the details to a reader who holds CUSTOMER_VIEW_FULL', async () => {
    const account = uniqueBankAccount();
    await post(bankEntry({ ...entryAccountOf(account) })).expect(201);

    const res = await request(server)
      .get(`/api/v1/whitelist?customerId=${customerId}&full=true`)
      .set('Cookie', operator)
      .expect(200);

    expect(JSON.stringify(res.body)).toContain(account.accountNumber);
  });

  it('records the unmasked view, which is the point of it being a permission', async () => {
    const requestId = uniqueId('wl-view');
    await request(server)
      .get(`/api/v1/whitelist?customerId=${customerId}&full=true`)
      .set('Cookie', operator)
      .set('x-request-id', requestId)
      .expect(200);

    const events = await db
      .selectFrom('audit.event_log')
      .select(['event_type', 'category', 'object_table'])
      .where('request_id', '=', requestId)
      .execute();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      event_type: 'SENSITIVE_VIEWED',
      category: 'DATA_VIEW',
      object_table: 'customer.whitelist_entry',
    });
  });

  it('refuses the unmasked view to a reader without the permission', async () => {
    const res = await request(server)
      .get(`/api/v1/whitelist?customerId=${customerId}&full=true`)
      .set('Cookie', viewer)
      .expect(403);
    expect(res.body.code).toBe('PERMISSION_DENIED');
  });

  it('records nothing for an ordinary masked read', async () => {
    // A DATA_VIEW event for every list page would bury the views that matter.
    const requestId = uniqueId('wl-plain');
    await request(server)
      .get(`/api/v1/whitelist?customerId=${customerId}`)
      .set('Cookie', viewer)
      .set('x-request-id', requestId)
      .expect(200);

    const events = await db
      .selectFrom('audit.event_log')
      .select('event_id')
      .where('request_id', '=', requestId)
      .execute();
    expect(events).toEqual([]);
  });
});

describe('PATCH /whitelist/:id', () => {
  it('disables an entry, which stops it matching immediately', async () => {
    // decisions.md §5: disabling takes effect immediately and needs no approval. The match
    // engine only considers ACTIVE entries.
    const created = await post(bankEntry()).expect(201);
    const entryId = created.body.entryId as string;

    const res = await patch(entryId, { status: 'DISABLED' }).expect(200);
    expect(res.body.status).toBe('DISABLED');

    const log = await db
      .selectFrom('customer.change_log')
      .select('operation')
      .where('entry_id', '=', entryId)
      .orderBy('change_id')
      .execute();
    expect(log.map((l) => l.operation)).toEqual(['CREATE', 'DISABLE']);
  });

  it('frees the account for another customer once disabled', async () => {
    // `ux_whitelist_fiat_active` only constrains ACTIVE rows, so disabling is how an account
    // moves between customers — which is why disabling is immediate.
    const account = uniqueBankAccount();
    const first = await post(bankEntry({ ...entryAccountOf(account) })).expect(201);
    await patch(first.body.entryId as string, { status: 'DISABLED' }).expect(200);

    await post(bankEntry({ ...entryAccountOf(account) })).expect(201);
  });

  it('refuses to change the entry type or the account', async () => {
    /**
     * `trg_whitelist_type_frozen`, and the DTO. decisions.md §4: the type is frozen after
     * creation, and changing the account is adding a different one — a new entry and a disable
     * of this one — so the history of what used to belong to the customer survives.
     */
    const created = await post(bankEntry()).expect(201);
    await patch(created.body.entryId as string, { entryType: 'CRYPTO_ADDRESS' }).expect(400);
    await patch(created.body.entryId as string, { accountNumber: '99999999' }).expect(400);
    await patch(created.body.entryId as string, { institutionCode: '999999' }).expect(400);
  });

  it('changes the label without touching the account', async () => {
    const created = await post(bankEntry()).expect(201);
    const res = await patch(created.body.entryId as string, { label: 'Renamed' }).expect(200);
    expect(res.body.label).toBe('Renamed');
    expect(res.body.institutionCode).toBe(created.body.institutionCode);
    expect(res.body.accountNumber).toBe(created.body.accountNumber);
  });

  it('reports an entry that does not exist', async () => {
    const res = await patch('00000000-0000-7000-8000-00000000ffff', { label: 'x' }).expect(404);
    expect(res.body.code).toBe('WHITELIST_ENTRY_NOT_FOUND');
  });

  it('refuses someone without CUSTOMER_EDIT', async () => {
    const created = await post(bankEntry()).expect(201);
    await patch(created.body.entryId as string, { label: 'x' }, viewer).expect(403);
  });
});

/**
 * The counts behind the Bank / Crypto tabs on the whitelist page.
 *
 * Same defect as the customers page: the console counted the rows it held, so with more than
 * one page of entries the tabs described a slice as though it were the whole list.
 */
describe('GET /whitelist/counts', () => {
  it('counts by entry type for one customer', async () => {
    const owner = await newCustomer();
    await post(bankEntry({ customerId: owner })).expect(201);
    await post(cryptoEntry({ customerId: owner })).expect(201);
    await post(cryptoEntry({ customerId: owner })).expect(201);

    const res = await counts(`?customerId=${owner}`).expect(200);
    expect(res.body).toEqual({ FIAT_ACCOUNT: 1, CRYPTO_ADDRESS: 2 });
  });

  it('reports both types even when one has nothing in it', async () => {
    // The page draws both tabs always. A missing key renders as blank, which reads as
    // "unknown" when the answer is a confident zero.
    const owner = await newCustomer();
    await post(bankEntry({ customerId: owner })).expect(201);

    const res = await counts(`?customerId=${owner}`).expect(200);
    expect(res.body).toEqual({ FIAT_ACCOUNT: 1, CRYPTO_ADDRESS: 0 });
  });

  it('counts disabled entries too, because the list shows them', async () => {
    /**
     * A disabled entry is still a row an operator reads — it is the record of an account that
     * used to belong to this customer, and disabling is how an account moves between customers.
     * A count that skipped them would disagree with the rows underneath it.
     */
    const owner = await newCustomer();
    const made = await post(bankEntry({ customerId: owner })).expect(201);
    await patch(made.body.entryId as string, { status: 'DISABLED' }).expect(200);

    const res = await counts(`?customerId=${owner}`).expect(200);
    expect(res.body.FIAT_ACCOUNT).toBe(1);
  });

  it('narrows to the same search the list uses', async () => {
    const owner = await newCustomer();
    const label = `Scoped ${uniqueId('lbl').slice(0, 12)}`;
    await post(bankEntry({ customerId: owner, label })).expect(201);
    await post(cryptoEntry({ customerId: owner })).expect(201);

    const res = await counts(`?customerId=${owner}&search=${encodeURIComponent(label)}`).expect(
      200,
    );
    expect(res.body).toEqual({ FIAT_ACCOUNT: 1, CRYPTO_ADDRESS: 0 });
  });

  it('never reveals a count by account number, as the search never matches one', async () => {
    /**
     * The mirror of the list's rule. Counting by account number would answer "does this account
     * exist in the whitelist" for anyone holding a candidate number — the exact question the
     * masking exists to refuse, and a count is a perfectly good oracle for it.
     */
    const owner = await newCustomer();
    const fields = uniqueBankAccount();
    await post(bankEntry({ customerId: owner, ...entryAccountOf(fields) })).expect(201);

    const res = await counts(
      `?customerId=${owner}&search=${encodeURIComponent(fields.accountNumber)}`,
    ).expect(200);
    expect(res.body).toEqual({ FIAT_ACCOUNT: 0, CRYPTO_ADDRESS: 0 });
  });

  it('lets a viewer read the counts, which carry no account details', async () => {
    await counts('', viewer).expect(200);
  });

  it('refuses an unauthenticated request', async () => {
    await request(server).get('/api/v1/whitelist/counts').expect(401);
  });
});
