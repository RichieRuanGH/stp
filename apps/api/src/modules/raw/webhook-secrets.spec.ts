import { webhookSecretsFor } from '../../config/app-config';
import { EnvWebhookSecretProvider } from './webhook-secrets';

const config = (secrets: Record<string, string[]>, sharedSecrets: string[]) => ({
  webhooks: { zaiSecret: null, secrets, sharedSecrets, toleranceSeconds: 300 },
});

describe('EnvWebhookSecretProvider', () => {
  it('gives a channel its own keys, current first', () => {
    const p = new EnvWebhookSecretProvider(config({ BCB: ['new', 'old'] }, ['shared']));
    expect(p.secretsFor('BCB')).toEqual(['new', 'old']);
  });

  it('gives a channel with none of its own the shared keys, so channels may share one', () => {
    const p = new EnvWebhookSecretProvider(config({ BCB: ['bcb'] }, ['shared']));
    expect(p.secretsFor('CAPAY')).toEqual(['shared']);
    expect(p.secretsFor('FIREBLOCKS')).toEqual(['shared']);
  });

  it("does not let one channel's own key become another channel's key", () => {
    const p = new EnvWebhookSecretProvider(config({ BCB: ['bcb'] }, []));
    expect(p.secretsFor('CAPAY')).toEqual([]);
  });

  it('answers empty when there is nothing, so the endpoint refuses instead of accepting unsigned', () => {
    expect(new EnvWebhookSecretProvider(config({}, [])).secretsFor('ZAI')).toEqual([]);
    expect(webhookSecretsFor({ secrets: {}, sharedSecrets: [] }, 'ZAI')).toEqual([]);
  });
});
