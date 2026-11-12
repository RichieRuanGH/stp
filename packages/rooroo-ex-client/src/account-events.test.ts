import { describe, expect, it } from 'vitest';
import { fetchAccountEvents, MAX_PAGES, type EventsSession } from './account-events';
import type { AccountEventsQuery } from './client';
import { HttpRooRooExClient } from './http-client';

/** The value, or a failure saying it was missing: a non-null assertion that lint accepts. */
function must<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('expected a value');
  return value;
}

const LEDGER = { provider: 'INTDIGI11', cptyOrg: 'ROOROO', cptyAccount: 'ROOROO' };
const QUERY: AccountEventsQuery = { ledger: LEDGER, fromDate: '2026-11-12' };

/** An event as Integral writes it: amounts are JSON numbers, not strings. */
function eventJson(id: string, amount = '1.0', extra = ''): string {
  return (
    `{"eventType":"Deposit","transactionId":"${id}","ticket":null,"externalTransactionId":"EXT-${id}",` +
    `"notes":"n","user":"BrokerUser1","createdDate":"2026-10-02T02:14:07Z","amount":${amount},` +
    `"balance":-101.0,"currency":"ETH"${extra}}`
  );
}

function page(events: string[], hasMore: boolean, total = events.length): string {
  return `{"events":[${events.join(',')}],"skipCount":0,"limit":1000,"totalCount":${total},"hasMore":${hasMore}}`;
}

function session() {
  const state = { invalidated: 0 };
  const s: EventsSession = {
    authorization: async () => 'TOKEN',
    invalidate: () => {
      state.invalidated += 1;
    },
  };
  return { s, state };
}

/** Answers each request in turn with `answers[i]` (the last one repeats); records the requests. */
function server(...answers: (() => Response)[]) {
  const seen: { url: URL; authorization: string | null }[] = [];
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    seen.push({
      url: new URL(String(input)),
      authorization: new Headers(init?.headers).get('authorization'),
    });
    const answer = answers[Math.min(seen.length - 1, answers.length - 1)];
    return must(answer)();
  }) as typeof fetch;
  return {
    seen,
    http: { baseUrl: 'https://uat.fxinside.net/fxi', timeoutMs: 5000, fetch: fetchFn },
  };
}

const json = (text: string, status = 200) => () =>
  new Response(text, { status, headers: { 'content-type': 'application/json' } });

describe('accountEvents', () => {
  it('sends providerOrg, cptyOrg, cptyLe, fromDate and the Authorization header, and no currency when none is given', async () => {
    const { s } = session();
    const { seen, http } = server(json(page([eventJson('1')], false)));
    const result = await fetchAccountEvents(s, http, QUERY);
    expect(result.ok).toBe(true);
    const q = must(seen[0]).url.searchParams;
    expect(must(seen[0]).url.pathname).toBe('/fxi/fxiapi/account/v1/accountEvents');
    expect(q.get('providerOrg')).toBe('INTDIGI11');
    expect(q.get('cptyOrg')).toBe('ROOROO');
    expect(q.get('cptyLe')).toBe('ROOROO');
    expect(q.get('fromDate')).toBe('2026-11-12');
    expect(q.has('currency')).toBe(false);
    expect(q.has('toDate')).toBe(false);
    expect(must(seen[0]).authorization).toBe('TOKEN');
  });

  it('sends currency when given', async () => {
    const { s } = session();
    const { seen, http } = server(json(page([], false)));
    await fetchAccountEvents(s, http, { ...QUERY, currency: 'ETH' });
    expect(must(seen[0]).url.searchParams.get('currency')).toBe('ETH');
  });

  it('keeps amounts as exact decimal strings', async () => {
    const { s } = session();
    const body = page(
      [eventJson('1', '500000.0'), eventJson('2', '0.000000000000000001')],
      false,
    ).replace('"balance":-101.0', '"balance":-500000.0');
    const { http } = server(json(body));
    const result = await fetchAccountEvents(s, http, QUERY);
    if (!result.ok) throw new Error(result.reason);
    expect(must(result.events[0]).amount).toBe('500000.0');
    expect(must(result.events[0]).balance).toBe('-500000.0');
    expect(must(result.events[1]).amount).toBe('0.000000000000000001');
    expect(must(result.events[0]).createdDate.toISOString()).toBe('2026-10-02T02:14:07.000Z');
    expect(must(result.events[0]).externalTransactionId).toBe('EXT-1');
    expect(must(result.events[0]).ticket).toBeNull();
    expect(result.evidence.kind).toBe('QUERY');
  });

  it('does not touch a note that merely contains the text "amount": 5', async () => {
    const { s } = session();
    const note = String.raw`say \"amount\": 5`;
    const body = page([eventJson('1').replace('"notes":"n"', `"notes":"${note}"`)], false);
    const { http } = server(json(body));
    const result = await fetchAccountEvents(s, http, QUERY);
    if (!result.ok) throw new Error(result.reason);
    expect(must(result.events[0]).notes).toBe('say "amount": 5');
  });

  it('follows hasMore until the last page', async () => {
    const { s } = session();
    const { seen, http } = server(
      json(page([eventJson('1'), eventJson('2')], true, 3)),
      json(page([eventJson('3')], false, 3)),
    );
    const result = await fetchAccountEvents(s, http, QUERY);
    if (!result.ok) throw new Error(result.reason);
    expect(result.events.map((e) => e.transactionId)).toEqual(['1', '2', '3']);
    expect(seen).toHaveLength(2);
    expect(must(seen[0]).url.searchParams.get('skipCount')).toBe('0');
    expect(must(seen[1]).url.searchParams.get('skipCount')).toBe('2');
  });

  it('fails the whole call on an amount in exponent form', async () => {
    const { s } = session();
    const { http } = server(json(page([eventJson('1'), eventJson('2', '1e-7')], false)));
    const result = await fetchAccountEvents(s, http, QUERY);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toMatch(/amount/);
  });

  it('fails the whole call on an unknown event type', async () => {
    const { s } = session();
    const body = page([eventJson('1').replace('"Deposit"', '"Trade"')], false);
    const { http } = server(json(body));
    const result = await fetchAccountEvents(s, http, QUERY);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toMatch(/eventType/);
  });

  it('reports an HTTP 400 message', async () => {
    const { s } = session();
    const { http } = server(json('{"message":"INVALID_TRADING_PARTY"}', 400));
    const result = await fetchAccountEvents(s, http, QUERY);
    expect(result).toEqual({
      ok: false,
      reason: expect.stringContaining('INVALID_TRADING_PARTY') as string,
    });
  });

  it('invalidates the session on 401 and returns ok:false', async () => {
    const { s, state } = session();
    const { http } = server(json('{"message":"NotAuthenticated"}', 401));
    const result = await fetchAccountEvents(s, http, QUERY);
    expect(result.ok).toBe(false);
    expect(state.invalidated).toBe(1);
  });

  it('stops after the page limit instead of looping', async () => {
    const { s } = session();
    const { seen, http } = server(json(page([eventJson('1')], true)));
    const result = await fetchAccountEvents(s, http, QUERY);
    expect(result.ok).toBe(false);
    expect(seen).toHaveLength(MAX_PAGES);
  });

  it('does not loop on hasMore with an empty page', async () => {
    const { s } = session();
    const { seen, http } = server(json(page([], true)));
    const result = await fetchAccountEvents(s, http, QUERY);
    expect(result.ok).toBe(false);
    expect(seen).toHaveLength(1);
  });

  it('reports a network failure instead of throwing', async () => {
    const { s } = session();
    const http = {
      baseUrl: 'https://uat.fxinside.net/fxi',
      timeoutMs: 5000,
      fetch: (async () => {
        throw new Error('socket hang up');
      }) as typeof fetch,
    };
    const result = await fetchAccountEvents(s, http, QUERY);
    expect(result).toEqual({ ok: false, reason: expect.stringContaining('socket hang up') as string });
  });

  it('is reachable through HttpRooRooExClient', async () => {
    const jwt = `x.${Buffer.from(JSON.stringify({ exp: 4_000_000_000 })).toString('base64url')}.y`;
    const fetchFn = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/login/token/mfa')) {
        return Response.json({
          status: 'OK',
          errorCode: 'INFO_2FA_CODE_REQUIRED',
          verificationToken: 'vt',
        });
      }
      if (url.endsWith('/verify/token/MFAToken')) {
        return Response.json({ status: 'OK', errorCode: null }, { headers: { Authorization: jwt } });
      }
      return new Response(page([eventJson('9')], false), { status: 200 });
    }) as typeof fetch;
    const client = new HttpRooRooExClient({
      baseUrl: 'https://uat.fxinside.net/fxi',
      credentials: { org: 'INTDIGI11', user: 'robot', password: 'pa55word' },
      otp: { next: async () => '123456' },
      fetch: fetchFn,
    });
    const result = await client.accountEvents(QUERY);
    if (!result.ok) throw new Error(result.reason);
    expect(result.events.map((e) => e.transactionId)).toEqual(['9']);
  });
});
