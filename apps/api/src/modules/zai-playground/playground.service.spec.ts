import { ZaiApiError } from '@stp/zai-client';
import { ApiError } from '../../common/db/pg-errors';
import type { ZaiClientSource } from '../zai/zai-client-source';
import { OPERATIONS, NPP_SIMULATOR_URL } from './playground-catalog';
import { PlaygroundService, buildRequest } from './playground.service';

const HOSTS = { coreApiUrl: 'https://core.test/', platformApiUrl: 'https://platform.test' };
const ACTOR = { userId: 'u1', requestId: 'r1', sessionId: 's1', clientIp: null, userAgent: null };
const op = (id: string) => {
  const found = OPERATIONS.find((o) => o.id === id);
  if (!found) throw new Error(`no operation ${id}`);
  return found;
};

type Raw = (r: unknown) => Promise<{ status: number; body: unknown }>;

function serviceWith(
  environment: 'PRELIVE' | 'PRODUCTION' | null,
  raw: Raw = async () => ({ status: 200, body: {} }),
) {
  const source = {
    current: async () =>
      environment === null
        ? { client: null, origin: { source: 'NONE' }, hosts: null, problem: null }
        : {
            client: { raw },
            origin: { source: 'DATABASE', credentialId: 'c', name: 'cred', environment },
            hosts: HOSTS,
            problem: null,
          },
  } as unknown as ZaiClientSource;
  return new PlaygroundService(source);
}

const code = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return e instanceof ApiError ? e.code : 'other';
  }
  return null;
};

describe('the test console only works against pre-live', () => {
  it('refuses a production credential and sends nothing', async () => {
    const raw = jest.fn();
    const svc = serviceWith('PRODUCTION', raw);
    expect(await code(svc.run('show-item', { id: 'i1' }, ACTOR))).toBe('PLAYGROUND_PRELIVE_ONLY');
    expect(raw).not.toHaveBeenCalled();
    expect((await svc.operations()).allowed).toBe(false);
  });

  it('refuses when no credential is on', async () => {
    const svc = serviceWith(null);
    expect(await code(svc.run('show-item', { id: 'i1' }, ACTOR))).toBe('ZAI_NOT_CONNECTED');
    expect((await svc.operations()).connected).toBe(false);
  });

  it('sends with a pre-live credential and keeps the status', async () => {
    const raw = jest.fn(async () => ({ status: 202, body: { ok: true } }));
    const r = await serviceWith('PRELIVE', raw).run('show-item', { id: 'i1' }, ACTOR);
    expect(r).toMatchObject({ status: 202, ok: true, body: { ok: true } });
    expect(r.request.url).toBe('https://core.test/items/i1');
    expect(raw).toHaveBeenCalledWith({ method: 'GET', host: 'core', path: '/items/i1' });
  });

  it('returns a refusal by Zai as a result, with its errors', async () => {
    const raw = jest.fn(async () => {
      throw new ZaiApiError(422, 'PATCH', '/items/i1/refund', { refund_amount: ['too big'] });
    });
    const r = await serviceWith('PRELIVE', raw).run(
      'refund',
      { id: 'i1', refund_amount: '99' },
      ACTOR,
    );
    expect(r).toMatchObject({ ok: false, status: 422, body: { refund_amount: ['too big'] } });
  });
});

describe('only listed calls can be sent', () => {
  it('knows nothing of an operation that is not in the catalog', async () => {
    expect(await code(serviceWith('PRELIVE').run('delete-everything', {}, ACTOR))).toBe(
      'PLAYGROUND_OPERATION_NOT_FOUND',
    );
  });

  it('refuses a value for a field the operation does not have', () => {
    expect(() => buildRequest(op('show-item'), { id: 'i1', path: '/users' }, HOSTS)).toThrow(
      expect.objectContaining({ code: 'PLAYGROUND_UNKNOWN_FIELD' }),
    );
  });

  it('keeps an id from adding a path segment or a query', () => {
    const { request } = buildRequest(op('show-item'), { id: '../users?x=1' }, HOSTS);
    expect(request.path).toBe('/items/..%2Fusers%3Fx%3D1');
  });
});

describe('typed values are checked before anything is sent', () => {
  it('needs the required fields', () => {
    expect(() => buildRequest(op('withdraw'), { id: 'w1', amount: '100' }, HOSTS)).toThrow(
      expect.objectContaining({ code: 'PLAYGROUND_FIELD_REQUIRED' }),
    );
  });

  it('sends numbers as numbers and leaves out what was not typed', () => {
    const { request } = buildRequest(
      op('withdraw'),
      { id: 'w1', account_id: 'b1', amount: ' 2500 ', reference_id: '  ' },
      HOSTS,
    );
    expect(request.body).toEqual({ account_id: 'b1', amount: 2500 });
  });

  it('refuses an amount that is not a whole number', () => {
    for (const bad of ['10.5', '-3', '1e3', 'abc']) {
      expect(() =>
        buildRequest(op('withdraw'), { id: 'w1', account_id: 'b1', amount: bad }, HOSTS),
      ).toThrow(expect.objectContaining({ code: 'PLAYGROUND_FIELD_INVALID' }));
    }
  });

  it('refuses a choice that is not on offer', () => {
    expect(() => buildRequest(op('verify-user'), { id: 'u1', type: 'anything' }, HOSTS)).toThrow(
      expect.objectContaining({ code: 'PLAYGROUND_FIELD_INVALID' }),
    );
  });

  it('puts query fields in the query and the NPP simulator on its own address', () => {
    const deposit = buildRequest(
      op('wallet-deposit'),
      { id: 'w1', account_id: 'a1', amount: '500' },
      HOSTS,
    );
    expect(deposit.request).toMatchObject({ query: { account_id: 'a1', amount: '500' } });
    const npp = buildRequest(
      op('npp-simulate'),
      { vaId: '803320103534137', amount: '2500' },
      HOSTS,
    );
    expect(npp.request).toMatchObject({
      baseUrl: NPP_SIMULATOR_URL,
      body: { vaId: '803320103534137', amount: 2500 },
    });
    expect(npp.shown.url).toBe(`${NPP_SIMULATOR_URL}/npp/receive-request`);
  });
});

describe('the catalog', () => {
  it('has unique ids, and every {placeholder} in a path is a path field', () => {
    expect(new Set(OPERATIONS.map((o) => o.id)).size).toBe(OPERATIONS.length);
    for (const o of OPERATIONS) {
      const placeholders = [...o.path.matchAll(/\{(\w+)\}/g)].map((m) => m[1]);
      const pathFields = o.fields.filter((f) => f.place === 'path').map((f) => f.name);
      expect(pathFields.sort()).toEqual(placeholders.sort());
    }
  });
});
