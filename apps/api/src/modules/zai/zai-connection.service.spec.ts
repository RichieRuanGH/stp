import { createZaiClient, ZAI_PRELIVE_URLS, type ZaiConfig } from '@stp/zai-client';
import { ZaiConnectionService } from './zai-connection.service';

const ZAI: ZaiConfig = {
  clientId: 'id',
  clientSecret: 'topsecret',
  scope: 's',
  ...ZAI_PRELIVE_URLS,
};
const webhooks = { zaiSecret: null, secrets: {}, sharedSecrets: [], toleranceSeconds: 300 };

describe('ZaiConnectionService', () => {
  it('reports unconfigured, with no client', async () => {
    const svc = new ZaiConnectionService(null, { zai: null, webhooks });
    expect(svc.status()).toEqual({
      configured: false,
      authUrl: null,
      coreApiUrl: null,
      platformApiUrl: null,
      webhookKeySet: false,
    });
    expect(await svc.check()).toMatchObject({
      ok: false,
      reason: expect.stringContaining('ZAI_CLIENT'),
    });
  });

  it('shows addresses and whether the webhook key is set, never a credential', () => {
    const svc = new ZaiConnectionService(createZaiClient(ZAI), {
      zai: ZAI,
      webhooks: {
        zaiSecret: 'k'.repeat(40),
        secrets: { ZAI: ['k'.repeat(40)] },
        sharedSecrets: [],
        toleranceSeconds: 300,
      },
    });
    const status = svc.status();
    expect(status.webhookKeySet).toBe(true);
    expect(JSON.stringify(status)).not.toContain('topsecret');
    expect(JSON.stringify(status)).not.toContain('kkkk');
  });

  it('checks the credentials: ok on a token, a plain reason when refused', async () => {
    const ok = createZaiClient(ZAI, {
      fetch: async () => Response.json({ access_token: 't', expires_in: 3600 }),
    });
    expect(await new ZaiConnectionService(ok, { zai: ZAI, webhooks }).check()).toMatchObject({
      ok: true,
      reason: null,
    });

    const refused = createZaiClient(ZAI, { fetch: async () => Response.json({}, { status: 401 }) });
    const result = await new ZaiConnectionService(refused, { zai: ZAI, webhooks }).check();
    expect(result.ok).toBe(false);
    expect(result.reason).toContain('401');
    expect(JSON.stringify(result)).not.toContain('topsecret');
  });
});
