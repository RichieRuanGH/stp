import { createZaiClient, ZAI_PRELIVE_URLS, type ZaiConfig } from '@stp/zai-client';
import type { ZaiClientLookup, ZaiClientSource } from './zai-client-source';
import { ZaiConnectionService } from './zai-connection.service';

const ZAI: ZaiConfig = {
  clientId: 'id',
  clientSecret: 'topsecret',
  scope: 's',
  ...ZAI_PRELIVE_URLS,
};
const HOSTS = {
  authUrl: ZAI.authUrl,
  coreApiUrl: ZAI.coreApiUrl,
  platformApiUrl: ZAI.platformApiUrl,
};
const webhooks = { zaiSecret: null, secrets: {}, sharedSecrets: [], toleranceSeconds: 300 };

const sourceOf = (lookup: ZaiClientLookup) =>
  ({ current: async () => lookup }) as unknown as ZaiClientSource;

const NONE: ZaiClientLookup = {
  client: null,
  origin: { source: 'NONE' },
  hosts: null,
  problem: null,
};

describe('ZaiConnectionService', () => {
  it('reports no credential in use, with no client: Zai cannot be connected', async () => {
    const svc = new ZaiConnectionService(sourceOf(NONE), { webhooks });
    expect(await svc.status()).toEqual({
      configured: false,
      source: 'NONE',
      credentialName: null,
      environment: null,
      authUrl: null,
      coreApiUrl: null,
      platformApiUrl: null,
      webhookKeySet: false,
      problem: null,
    });
    expect(await svc.check()).toMatchObject({
      ok: false,
      reason: expect.stringContaining('Zai configuration') as string,
    });
  });

  it('says why the switched-on credential cannot be used', async () => {
    const svc = new ZaiConnectionService(
      sourceOf({ ...NONE, problem: 'the stored Zai credentials cannot be opened (bad key)' }),
      { webhooks },
    );
    expect((await svc.status()).problem).toContain('cannot be opened');
    expect((await svc.check()).reason).toContain('cannot be opened');
  });

  it('names the credential in use and where it came from', async () => {
    const svc = new ZaiConnectionService(
      sourceOf({
        client: createZaiClient(ZAI),
        origin: { source: 'DATABASE', credentialId: 'c1', name: 'Live', environment: 'PRODUCTION' },
        hosts: HOSTS,
        problem: null,
      }),
      { webhooks },
    );
    expect(await svc.status()).toMatchObject({
      configured: true,
      source: 'DATABASE',
      credentialName: 'Live',
      environment: 'PRODUCTION',
      authUrl: ZAI.authUrl,
    });
  });

  it('shows whether the webhook key is set, never a credential or the key', async () => {
    const svc = new ZaiConnectionService(
      sourceOf({
        client: createZaiClient(ZAI),
        origin: { source: 'DATABASE', credentialId: 'c1', name: 'Live', environment: 'PRELIVE' },
        hosts: HOSTS,
        problem: null,
      }),
      {
        webhooks: {
          zaiSecret: 'k'.repeat(40),
          secrets: { ZAI: ['k'.repeat(40)] },
          sharedSecrets: [],
          toleranceSeconds: 300,
        },
      },
    );
    const status = await svc.status();
    expect(status.webhookKeySet).toBe(true);
    expect(JSON.stringify(status)).not.toContain('topsecret');
    expect(JSON.stringify(status)).not.toContain('kkkk');
  });

  it('checks the credentials: ok on a token, a plain reason when refused', async () => {
    const lookupOf = (fetch: () => Promise<Response>): ZaiClientLookup => ({
      client: createZaiClient(ZAI, { fetch }),
      origin: { source: 'DATABASE', credentialId: 'c1', name: 'Live', environment: 'PRELIVE' },
      hosts: HOSTS,
      problem: null,
    });
    const ok = lookupOf(async () => Response.json({ access_token: 't', expires_in: 3600 }));
    expect(await new ZaiConnectionService(sourceOf(ok), { webhooks }).check()).toMatchObject({
      ok: true,
      reason: null,
    });

    const refused = lookupOf(async () => Response.json({}, { status: 401 }));
    const result = await new ZaiConnectionService(sourceOf(refused), { webhooks }).check();
    expect(result.ok).toBe(false);
    expect(result.reason).toContain('401');
    expect(JSON.stringify(result)).not.toContain('topsecret');
  });
});
