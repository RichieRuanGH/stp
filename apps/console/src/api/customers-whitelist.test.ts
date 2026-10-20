import { beforeEach, describe, expect, it, vi } from 'vitest';
import { installFakeApi } from '../test/fake-api';
import { createCustomer, customerCounts, listCustomers, updateCustomer } from './customers';
import {
  createWhitelistEntry,
  listWhitelist,
  updateWhitelistEntry,
  whitelistCounts,
} from './whitelist';

/**
 * The customers and whitelist boundary.
 *
 * The console and the API name the same things differently — `BANK`/`FIAT_ACCOUNT`,
 * `tag`/`memoTag` — and this module is where the two meet.
 * Every test here asserts the translation in one direction or the other, because a mapping that
 * is wrong in one direction is silent: a whitelist entry sent with the wrong field name is
 * refused as a validation error, and one READ with the wrong field name renders as blank, which
 * looks like an entry with no account on it.
 */

/** One whitelist entry as `apps/api` returns it, masked (the default read). */
const API_BANK_ENTRY = {
  entryId: 'e-1',
  customerId: 'c-1',
  customerName: 'Harbour Lane Capital',
  entryType: 'FIAT_ACCOUNT',
  label: 'Operating account',
  currency: 'AUD',
  accountName: 'Harbour Lane Capital',
  institutionCode: '082082',
  accountNumber: '****4417',
  address: null,
  network: null,
  memoTag: null,
  note: null,
  status: 'ACTIVE',
  createdAt: '2026-10-08T01:00:00.000Z',
  updatedAt: '2026-10-08T01:00:00.000Z',
};

const API_CRYPTO_ENTRY = {
  ...API_BANK_ENTRY,
  entryId: 'e-2',
  entryType: 'CRYPTO_ADDRESS',
  label: 'Treasury wallet',
  currency: 'USDT_ERC20',
  accountName: null,
  institutionCode: null,
  accountNumber: null,
  address: '****8f21',
  network: 'ethereum',
  memoTag: '****9012',
};

const sentTo = (path: string) => {
  const calls = vi.mocked(globalThis.fetch).mock.calls;
  const call = calls.find(([input]) => String(input).includes(path));
  if (!call) throw new Error(`nothing was sent to ${path}. Sent: ${calls.map((c) => c[0])}`);
  const [url, init] = call;
  return {
    url: new URL(String(url)),
    method: init?.method ?? 'GET',
    body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null,
  };
};

beforeEach(() => {
  installFakeApi();
});

describe('customers boundary', () => {
  it('reaches the API and reports itself wired', async () => {
    const page = await listCustomers({ search: '', status: '' });
    expect(page.wired).toBe(true);
    expect(sentTo('/api/v1/customers').url.pathname).toBe('/api/v1/customers');
  });

  it('sends the search and the status tab to the API rather than filtering locally', async () => {
    /**
     * The list is one page of at most 50. Filtering locally meant the tabs and the search
     * described the slice the console happened to be holding, so a 51st customer was invisible
     * to a search that should have found them — and an operator who cannot find a customer
     * creates a second one.
     */
    await listCustomers({ search: 'Harbour', status: 'SUSPENDED' });
    const { url } = sentTo('/api/v1/customers');
    expect(url.searchParams.get('search')).toBe('Harbour');
    expect(url.searchParams.get('status')).toBe('SUSPENDED');
  });

  it('omits the status when the tab is All, because absent means no filter', async () => {
    await listCustomers({ search: '', status: '' });
    expect(sentTo('/api/v1/customers').url.searchParams.has('status')).toBe(false);
  });

  it('asks for the tab counts under the same search as the list', async () => {
    await customerCounts('Harbour');
    const { url } = sentTo('/api/v1/customers/counts');
    expect(url.searchParams.get('search')).toBe('Harbour');
  });

  it('sends a new customer with the API field names', async () => {
    installFakeApi({
      'POST /api/v1/customers': { status: 201, body: { customerId: 'c-9' } },
    });
    await createCustomer({
      name: 'Northwind',
      ledgerProvider: 'INTDIGI11',
      ledgerCptyOrg: 'ROOROO',
      ledgerCptyAccount: 'LE1',
      note: 'onboarded',
    });

    const { method, body } = sentTo('/api/v1/customers');
    expect(method).toBe('POST');
    expect(body).toEqual({
      name: 'Northwind',
      ledgerProvider: 'INTDIGI11',
      ledgerCptyOrg: 'ROOROO',
      ledgerCptyAccount: 'LE1',
      note: 'onboarded',
    });
  });

  it('omits a note nobody typed instead of sending an empty string', async () => {
    // `@MaxLength(1000)` accepts '' and it would be stored as a note that is not one. Absent is
    // the only way to say "there is no note".
    installFakeApi({ 'POST /api/v1/customers': { status: 201, body: { customerId: 'c-9' } } });
    await createCustomer({
      name: 'Northwind',
      ledgerProvider: 'INTDIGI11',
      ledgerCptyOrg: 'ROOROO',
      ledgerCptyAccount: 'LE1',
      note: null,
    });

    expect(sentTo('/api/v1/customers').body).toEqual({
      name: 'Northwind',
      ledgerProvider: 'INTDIGI11',
      ledgerCptyOrg: 'ROOROO',
      ledgerCptyAccount: 'LE1',
    });
  });

  it('patches only what changed, so the change log records a real change', async () => {
    /**
     * `CustomersService` refuses a body that changes nothing, and every field sent is a field
     * the change log reports as touched. Sending the whole form on every edit would fill the
     * customer book's history with rows claiming the name changed when only the note did.
     */
    installFakeApi({ 'PATCH /api/v1/customers/c-1': { status: 200, body: { customerId: 'c-1' } } });
    await updateCustomer('c-1', { note: 'new note' });

    const { method, body } = sentTo('/api/v1/customers/c-1');
    expect(method).toBe('PATCH');
    expect(body).toEqual({ note: 'new note' });
  });
});

describe('whitelist boundary', () => {
  it('asks for bank entries by the API name for them', async () => {
    await listWhitelist({ kind: 'BANK' });
    expect(sentTo('/api/v1/whitelist').url.searchParams.get('entryType')).toBe('FIAT_ACCOUNT');
  });

  it('asks for crypto entries by the API name for them', async () => {
    await listWhitelist({ kind: 'CRYPTO' });
    expect(sentTo('/api/v1/whitelist').url.searchParams.get('entryType')).toBe('CRYPTO_ADDRESS');
  });

  it('reads a bank entry back into the console names', async () => {
    installFakeApi({
      'GET /api/v1/whitelist': { status: 200, body: { rows: [API_BANK_ENTRY], total: 1 } },
    });
    const page = await listWhitelist({ kind: 'BANK' });

    expect(page.wired).toBe(true);
    expect(page.rows[0]).toMatchObject({
      entryId: 'e-1',
      entryType: 'BANK',
      label: 'Operating account',
      currency: 'AUD',
      institutionCode: '082082',
      accountNumber: '****4417',
      customerName: 'Harbour Lane Capital',
      status: 'ACTIVE',
    });
  });

  it('reads a crypto entry back, mapping memoTag to the tag the form calls it', async () => {
    installFakeApi({
      'GET /api/v1/whitelist': { status: 200, body: { rows: [API_CRYPTO_ENTRY], total: 1 } },
    });
    const page = await listWhitelist({ kind: 'CRYPTO' });

    expect(page.rows[0]).toMatchObject({
      entryType: 'CRYPTO',
      address: '****8f21',
      network: 'ethereum',
      tag: '****9012',
    });
  });

  it('gives a crypto entry no bank account', async () => {
    installFakeApi({
      'GET /api/v1/whitelist': { status: 200, body: { rows: [API_CRYPTO_ENTRY], total: 1 } },
    });
    const page = await listWhitelist({ kind: 'CRYPTO' });
    expect(page.rows[0]).toMatchObject({ institutionCode: null, accountNumber: null });
  });

  it('keeps the masked values exactly as the API sent them', async () => {
    /**
     * The console never unmasks and never re-derives. `****4417` is the answer; a boundary that
     * tried to tidy it would either invent digits or hide that a value is masked at all, and an
     * operator comparing an account against a bank statement has to be able to see which it is.
     */
    installFakeApi({
      'GET /api/v1/whitelist': { status: 200, body: { rows: [API_BANK_ENTRY], total: 1 } },
    });
    const page = await listWhitelist({ kind: 'BANK' });
    expect(page.rows[0]?.accountNumber).toBe('****4417');
  });

  it('sends a new bank entry with the API field names', async () => {
    installFakeApi({
      'POST /api/v1/whitelist': {
        status: 201,
        body: { entries: [API_BANK_ENTRY], requestIds: [] },
      },
    });
    await createWhitelistEntry({
      customerId: 'c-1',
      entryType: 'BANK',
      label: 'Operating account',
      currencies: ['AUD'],
      institutionCode: '082-082',
      accountNumber: '1441 7000',
      note: null,
    });

    const { method, body } = sentTo('/api/v1/whitelist');
    expect(method).toBe('POST');
    expect(body).toEqual({
      customerId: 'c-1',
      entryType: 'FIAT_ACCOUNT',
      label: 'Operating account',
      currencies: ['AUD'],
      // Sent exactly as typed. `customer.check_account_parts` strips the separators; normalising
      // here would make two authorities for one rule.
      institutionCode: '082-082',
      accountNumber: '1441 7000',
    });
  });

  it('sends a new crypto entry without any of the bank fields', async () => {
    // `ck_whitelist_crypto` refuses a row carrying the other kind's columns, and the DTO
    // refuses the body first. A mapper that sent `institutionCode: null` would be a 400.
    installFakeApi({
      'POST /api/v1/whitelist': {
        status: 201,
        body: { entries: [API_CRYPTO_ENTRY], requestIds: [] },
      },
    });
    await createWhitelistEntry({
      customerId: 'c-1',
      entryType: 'CRYPTO',
      label: 'Treasury wallet',
      currencies: ['USDT_ERC20'],
      address: '0xAbC',
      network: 'ethereum',
      tag: null,
      note: null,
    });

    expect(sentTo('/api/v1/whitelist').body).toEqual({
      customerId: 'c-1',
      entryType: 'CRYPTO_ADDRESS',
      label: 'Treasury wallet',
      currencies: ['USDT_ERC20'],
      address: '0xAbC',
      network: 'ethereum',
    });
  });

  it('sends the address exactly as typed, letting the database normalise the case', async () => {
    /**
     * `customer.normalise_crypto_address` lower-cases an EVM address, and the deposit side goes
     * through the same function — that shared normalisation is what makes a checksum-cased
     * deposit match a lower-cased entry. Lower-casing here instead would be a second copy of
     * the rule, and the two drifted apart once already.
     */
    installFakeApi({
      'POST /api/v1/whitelist': {
        status: 201,
        body: { entries: [API_CRYPTO_ENTRY], requestIds: [] },
      },
    });
    await createWhitelistEntry({
      customerId: 'c-1',
      entryType: 'CRYPTO',
      label: 'w',
      currencies: ['USDT_ERC20'],
      address: '0xAbCdEf0123456789',
      network: 'ethereum',
      tag: null,
      note: null,
    });

    expect(sentTo('/api/v1/whitelist').body?.['address']).toBe('0xAbCdEf0123456789');
  });

  it('patches only the three things an entry allows to change', async () => {
    // `UpdateWhitelistEntryDto` takes label, note and status and nothing else: the type, the
    // format and the account details are frozen, because an entry whose account changed is a
    // different account and belongs in a new entry.
    installFakeApi({ 'PATCH /api/v1/whitelist/e-1': { status: 200, body: API_BANK_ENTRY } });
    await updateWhitelistEntry('e-1', { label: 'Renamed', status: 'DISABLED' });

    const { method, body } = sentTo('/api/v1/whitelist/e-1');
    expect(method).toBe('PATCH');
    expect(body).toEqual({ label: 'Renamed', status: 'DISABLED' });
  });

  it('asks for the tab counts in the console names', async () => {
    installFakeApi({
      'GET /api/v1/whitelist/counts': {
        status: 200,
        body: { FIAT_ACCOUNT: 3, CRYPTO_ADDRESS: 2 },
      },
    });
    const counts = await whitelistCounts({ search: 'Harbour' });

    expect(counts).toEqual({ BANK: 3, CRYPTO: 2 });
    expect(sentTo('/api/v1/whitelist/counts').url.searchParams.get('search')).toBe('Harbour');
  });
});
