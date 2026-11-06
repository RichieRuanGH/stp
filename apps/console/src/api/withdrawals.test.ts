import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isApiError } from './errors';
import {
  endEntrySession,
  enterWithdrawal,
  getWithdrawal,
  listEntryLocks,
  listWithdrawals,
  refreshEntrySession,
  renewEntrySession,
  resolveWithdrawal,
  startEntrySession,
} from './withdrawals';

const fetchMock = vi.fn();

const answer = (status: number, body: unknown) =>
  Promise.resolve(new Response(status === 204 ? null : JSON.stringify(body), { status }));

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

const lastCall = () => {
  const [url, init] = fetchMock.mock.calls.at(-1) as [string, RequestInit];
  return {
    url,
    method: init.method ?? 'GET',
    headers: new Headers(init.headers),
    body: init.body === undefined ? undefined : (JSON.parse(String(init.body)) as unknown),
  };
};

describe('entry sessions', () => {
  it('starts a session for a customer, and asks to take over only when told to', async () => {
    fetchMock.mockImplementation(() => answer(201, { sessionToken: 't', figures: [] }));
    await startEntrySession('c-1');
    expect(lastCall()).toMatchObject({
      url: expect.stringContaining('/api/v1/withdrawals/entry-sessions'),
      method: 'POST',
      body: { customerId: 'c-1' },
    });
    await startEntrySession('c-1', true);
    expect(lastCall().body).toEqual({ customerId: 'c-1', takeOver: true });
  });

  it('carries the details of a refusal, so the page can name who holds the lock', async () => {
    fetchMock.mockReturnValue(
      answer(409, { code: 'CUSTOMER_LOCKED', message: 'Locked.', details: { heldByName: 'Lena' } }),
    );
    const error = await startEntrySession('c-1').catch((e: unknown) => e);
    expect(isApiError(error, 'CUSTOMER_LOCKED')).toBe(true);
    expect((error as { details: unknown }).details).toEqual({ heldByName: 'Lena' });
  });

  it('renews, refreshes and ends by token', async () => {
    fetchMock.mockImplementation(() => answer(200, {}));
    await renewEntrySession('tok');
    expect(lastCall()).toMatchObject({ method: 'POST' });
    expect(lastCall().url).toContain('/entry-sessions/tok/renew');
    await refreshEntrySession('tok');
    expect(lastCall().url).toContain('/entry-sessions/tok/refresh');

    fetchMock.mockImplementation(() => answer(204, null));
    await endEntrySession('tok', { keepalive: true });
    expect(lastCall()).toMatchObject({ method: 'DELETE' });
    expect(fetchMock.mock.calls.at(-1)?.[1]).toMatchObject({ keepalive: true });
  });

  it("lists locks, leaving out the caller's own session", async () => {
    fetchMock.mockImplementation(() => answer(200, { locks: [{ customerId: 'c-2' }] }));
    const locks = await listEntryLocks('tok');
    expect(lastCall().url).toContain('entry-locks?exceptSession=tok');
    expect(locks).toEqual([{ customerId: 'c-2' }]);
  });
});

describe('enterWithdrawal', () => {
  it('sends the idempotency key and the session as headers, and the amount as a string', async () => {
    fetchMock.mockImplementation(() => answer(201, { withdrawal: {} }));
    await enterWithdrawal(
      { customerId: 'c-1', transactionId: 'T1', currency: 'USD', amount: '70.000000000000000001' },
      'session-1',
      'key-12345678',
      'because',
    );
    const call = lastCall();
    expect(call.url).toContain('/api/v1/withdrawals/manual');
    expect(call.headers.get('idempotency-key')).toBe('key-12345678');
    expect(call.headers.get('x-entry-session')).toBe('session-1');
    expect(call.body).toEqual({
      customerId: 'c-1',
      transactionId: 'T1',
      currency: 'USD',
      amount: '70.000000000000000001',
      reason: 'because',
    });
  });

  it('leaves out an empty note and an absent reason', async () => {
    fetchMock.mockImplementation(() => answer(201, { withdrawal: {} }));
    await enterWithdrawal(
      { customerId: 'c-1', transactionId: 'T1', currency: 'USD', amount: '1', note: '' },
      's',
      'key-12345678',
    );
    expect(lastCall().body).not.toHaveProperty('note');
    expect(lastCall().body).not.toHaveProperty('reason');
  });
});

describe('reading and resolving', () => {
  it('lists with the status and search the page chose, and reports the page as wired', async () => {
    fetchMock.mockImplementation(() => answer(200, { rows: [], total: 0 }));
    const page = await listWithdrawals({ status: 'NEEDS_REVIEW', search: 'ab', offset: 50 });
    expect(lastCall().url).toContain('status=NEEDS_REVIEW');
    expect(lastCall().url).toContain('search=ab');
    expect(lastCall().url).toContain('offset=50');
    expect(page.wired).toBe(true);
    await listWithdrawals({ status: 'all', search: '' });
    expect(lastCall().url).not.toContain('status=');
  });

  it('gets one and resolves one', async () => {
    fetchMock.mockImplementation(() => answer(200, {}));
    await getWithdrawal('w-1');
    expect(lastCall().url).toContain('/api/v1/withdrawals/w-1');
    await resolveWithdrawal('w-1', { outcome: 'DEBITED', note: 'seen on Integral' });
    expect(lastCall()).toMatchObject({
      method: 'POST',
      body: { outcome: 'DEBITED', note: 'seen on Integral' },
    });
    expect(lastCall().url).toContain('/w-1/resolve');
  });
});
