import { describe, expect, it } from 'vitest';
import {
  createZaiClient,
  ZaiApiError,
  ZaiAuthError,
  ZaiConfigError,
  zaiConfigFromEnv,
  ZAI_PRELIVE_URLS,
  type ZaiConfig,
} from './index';

const CONFIG: ZaiConfig = {
  clientId: 'id-1',
  clientSecret: 'secret-1',
  scope: 'scope-1',
  ...ZAI_PRELIVE_URLS,
};

interface Call {
  readonly url: string;
  readonly method: string;
  readonly auth: string | null;
  readonly body: unknown;
}

/** A fake Zai: the token endpoint plus whatever `respond` returns for other calls. */
function fakeZai(respond: (call: Call, n: number) => Response) {
  const calls: Call[] = [];
  let tokens = 0;
  const fetch = async (url: string, init: RequestInit): Promise<Response> => {
    if (url === CONFIG.authUrl) {
      tokens += 1;
      return Response.json({ access_token: `token-${tokens}`, expires_in: 3600 });
    }
    const headers = new Headers(init.headers);
    const call: Call = {
      url,
      method: String(init.method),
      auth: headers.get('authorization'),
      body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined,
    };
    calls.push(call);
    return respond(call, calls.length);
  };
  return { fetch, calls, tokenRequests: () => tokens };
}

describe('zaiConfigFromEnv', () => {
  it('names every missing variable and never a value', () => {
    expect(() => zaiConfigFromEnv({ ZAI_CLIENT_ID: 'abc' })).toThrow(
      'missing: ZAI_CLIENT_SECRET, ZAI_SCOPE',
    );
    expect(() => zaiConfigFromEnv({})).toThrow(ZaiConfigError);
  });

  it('defaults to the pre-live addresses and honours a prefix and overrides', () => {
    const env = {
      X_CLIENT_ID: 'a',
      X_CLIENT_SECRET: 'b',
      X_SCOPE: 'c',
      X_API_URL: 'https://core.example',
    };
    expect(zaiConfigFromEnv(env, 'X_')).toMatchObject({
      authUrl: ZAI_PRELIVE_URLS.authUrl,
      coreApiUrl: 'https://core.example',
      platformApiUrl: ZAI_PRELIVE_URLS.platformApiUrl,
    });
  });
});

describe('ZaiHttp via the client', () => {
  it('sends the bearer token, and reuses one token across calls', async () => {
    const z = fakeZai(() => Response.json({ users: { id: 'u1' } }));
    const zai = createZaiClient(CONFIG, { fetch: z.fetch });
    await zai.users.show('u1');
    await zai.users.show('u2');
    expect(z.tokenRequests()).toBe(1);
    expect(z.calls.map((c) => c.auth)).toEqual(['Bearer token-1', 'Bearer token-1']);
  });

  it('shares one token request between concurrent calls', async () => {
    const z = fakeZai(() => Response.json({}));
    const zai = createZaiClient(CONFIG, { fetch: z.fetch });
    await Promise.all([zai.users.show('a'), zai.users.show('b'), zai.users.show('c')]);
    expect(z.tokenRequests()).toBe(1);
  });

  it('routes each call to the right host and encodes path parameters', async () => {
    const z = fakeZai(() => Response.json({}));
    const zai = createZaiClient(CONFIG, { fetch: z.fetch });
    await zai.users.show('a/b?c');
    await zai.virtualAccounts.show('va-1');
    await zai.transactions.supplementaryData('t-1');
    expect(z.calls.map((c) => c.url)).toEqual([
      'https://test.api.promisepay.com/users/a%2Fb%3Fc',
      'https://sandbox.au-0000.api.assemblypay.com/virtual_accounts/va-1',
      'https://sandbox.au-0000.api.assemblypay.com/transactions/t-1/supplementary_data',
    ]);
  });

  it('refreshes the token and retries once on a 401', async () => {
    const z = fakeZai((call, n) =>
      n === 1
        ? Response.json({ errors: 'expired' }, { status: 401 })
        : Response.json({ ok: call.auth }),
    );
    const zai = createZaiClient(CONFIG, { fetch: z.fetch });
    await expect(zai.users.show('u')).resolves.toEqual({ ok: 'Bearer token-2' });
    expect(z.tokenRequests()).toBe(2);
  });

  it('does not loop on a second 401', async () => {
    const z = fakeZai(() => Response.json({ errors: 'no' }, { status: 401 }));
    const zai = createZaiClient(CONFIG, { fetch: z.fetch });
    await expect(zai.users.show('u')).rejects.toMatchObject({ status: 401 });
    expect(z.calls).toHaveLength(2);
  });

  it("maps a non-2xx answer to ZaiApiError with Zai's errors, without the request body", async () => {
    const z = fakeZai(() => Response.json({ errors: { pay_id: ['is invalid'] } }, { status: 400 }));
    const zai = createZaiClient(CONFIG, { fetch: z.fetch });
    const err = await zai.virtualAccounts
      .registerPayId('va-1', { pay_id: 'bad', pay_id_name: 'n', owner_legal_name: 'o' })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ZaiApiError);
    expect(err).toMatchObject({ status: 400, method: 'POST', errors: { pay_id: ['is invalid'] } });
    expect((err as ZaiApiError).message).not.toContain('secret');
    expect((err as ZaiApiError).isClientError).toBe(true);
  });

  it('throws ZaiAuthError, with no body echoed, when the credentials are refused', async () => {
    const zai = createZaiClient(CONFIG, {
      fetch: async () => Response.json({ error: 'bad client id-1' }, { status: 401 }),
    });
    const err = await zai.users.show('u').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ZaiAuthError);
    expect((err as Error).message).not.toContain('id-1');
    await expect(zai.checkCredentials()).rejects.toBeInstanceOf(ZaiAuthError);
  });
});

describe('resources', () => {
  it('registers a PayID with the body Zai documents', async () => {
    const z = fakeZai(() =>
      Response.json({ id: 'p1', status: 'pending_activation' }, { status: 202 }),
    );
    const zai = createZaiClient(CONFIG, { fetch: z.fetch });
    await zai.virtualAccounts.registerPayId('va-1', {
      pay_id: 'a@pay.example',
      pay_id_name: 'Acme',
      owner_legal_name: 'Acme Pty Ltd',
    });
    expect(z.calls[0]).toMatchObject({
      method: 'POST',
      body: {
        pay_id: 'a@pay.example',
        type: 'EMAIL',
        details: { pay_id_name: 'Acme', owner_legal_name: 'Acme Pty Ltd' },
      },
    });
  });

  it('closes a virtual account and deregisters a PayID by status', async () => {
    const z = fakeZai(() => Response.json({ id: 'x' }, { status: 202 }));
    const zai = createZaiClient(CONFIG, { fetch: z.fetch });
    await zai.virtualAccounts.close('va-1');
    await zai.virtualAccounts.deregisterPayId('p-1');
    expect(z.calls.map((c) => [c.method, c.url.split('.com')[1], c.body])).toEqual([
      ['PATCH', '/virtual_accounts/va-1/status', { status: 'closed' }],
      ['PATCH', '/pay_ids/p-1/status', { status: 'deregistered' }],
    ]);
  });

  it('upserts a webhook: updates the existing one for the object type, else creates', async () => {
    const input = {
      url: 'https://x/api/v1/webhooks/zai',
      object_type: 'transactions',
      enabled: true,
    };
    const existing = fakeZai(() =>
      Response.json({ webhooks: [{ id: 'w1', object_type: 'transactions' }] }),
    );
    await createZaiClient(CONFIG, { fetch: existing.fetch }).webhooks.upsert(input);
    expect(existing.calls.map((c) => `${c.method} ${c.url.split('.com')[1]}`)).toEqual([
      'GET /webhooks',
      'PATCH /webhooks/w1',
    ]);

    const none = fakeZai(() => Response.json([]));
    await createZaiClient(CONFIG, { fetch: none.fetch }).webhooks.upsert(input);
    expect(none.calls.map((c) => c.method)).toEqual(['GET', 'POST']);
  });

  it('sends refund fields as JSON to the item', async () => {
    const z = fakeZai(() => Response.json({ items: { id: 'i1' } }));
    await createZaiClient(CONFIG, { fetch: z.fetch }).items.refund('i1', {
      refund_amount: 500,
      refund_message: 'wrong payer',
    });
    expect(z.calls[0]).toMatchObject({
      method: 'PATCH',
      body: { refund_amount: 500, refund_message: 'wrong payer' },
    });
  });
});

describe('checkStatus', () => {
  const AUTH_ORIGIN = new URL(CONFIG.authUrl).origin;

  const clientWith = (fetch: (url: string, init: RequestInit) => Promise<Response>) =>
    createZaiClient(CONFIG, { fetch });

  it('asks the auth host, not the API hosts, and sends no token', async () => {
    const seen: { url: string; auth: string | null }[] = [];
    const z = clientWith(async (url, init) => {
      seen.push({ url, auth: new Headers(init.headers).get('authorization') });
      return Response.json({ status: 'healthy' });
    });
    await expect(z.checkStatus()).resolves.toBeUndefined();
    expect(seen).toEqual([{ url: `${AUTH_ORIGIN}/status`, auth: null }]);
  });

  it('rejects with the status when Zai answers an error', async () => {
    const z = clientWith(async () => Response.json({ errors: 'down' }, { status: 503 }));
    await expect(z.checkStatus()).rejects.toMatchObject({ name: 'ZaiApiError', status: 503 });
  });

  it('rejects when a 2xx answer does not say healthy', async () => {
    for (const body of [{ status: 'degraded' }, {}, null]) {
      const z = clientWith(async () => Response.json(body));
      await expect(z.checkStatus()).rejects.toMatchObject({ name: 'ZaiApiError' });
    }
  });

  it('rejects with a network error when nothing answers', async () => {
    const z = clientWith(async () => {
      throw new Error('socket hang up');
    });
    await expect(z.checkStatus()).rejects.toMatchObject({
      name: 'ZaiNetworkError',
      timedOut: false,
    });
  });

  it('never asks for a token', async () => {
    let tokenRequests = 0;
    const z = clientWith(async (url) => {
      if (url === CONFIG.authUrl) tokenRequests += 1;
      return Response.json({ status: 'healthy' });
    });
    await z.checkStatus();
    expect(tokenRequests).toBe(0);
  });
});
