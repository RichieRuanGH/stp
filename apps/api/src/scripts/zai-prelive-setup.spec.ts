import { buildPlan, DEFAULT_WEBHOOKS_API_URL, DEFAULT_AUTH_URL, mask } from './zai-prelive-setup';

const env = {
  STP_ZAI_CLIENT_ID: 'client-id-value',
  STP_ZAI_CLIENT_SECRET: 'client-secret-value',
  STP_ZAI_SCOPE: 'scope-value',
  STP_ZAI_WEBHOOK_SECRET: 'zai-test-secret-0123456789abcdefghijkl',
};

describe('buildPlan', () => {
  it('uses the pre-live addresses by default', () => {
    const plan = buildPlan(env, 'https://example.ngrok.app/api/v1/webhooks/zai');
    expect(plan.authUrl).toBe(DEFAULT_AUTH_URL);
    expect(plan.webhooksApiUrl).toBe(DEFAULT_WEBHOOKS_API_URL);
    expect(DEFAULT_AUTH_URL).toBe('https://au-0000.sandbox.auth.assemblypay.com/tokens');
    expect(DEFAULT_WEBHOOKS_API_URL).toBe('https://sandbox.au-0000.api.assemblypay.com');
  });

  it('uses STP_ZAI_WEBHOOKS_API_URL for the webhook calls and ignores the core API address', () => {
    const plan = buildPlan(
      {
        ...env,
        STP_ZAI_API_URL: 'https://test.api.promisepay.com/',
        STP_ZAI_WEBHOOKS_API_URL: 'https://webhooks.example.test/',
      },
      'https://example.ngrok.app/api/v1/webhooks/zai',
    );
    expect(plan.webhooksApiUrl).toBe('https://webhooks.example.test');
    expect(
      buildPlan(
        { ...env, STP_ZAI_API_URL: 'https://test.api.promisepay.com/' },
        'https://example.ngrok.app/api/v1/webhooks/zai',
      ).webhooksApiUrl,
    ).toBe(DEFAULT_WEBHOOKS_API_URL);
  });

  it('names every missing variable and never a value', () => {
    expect(() => buildPlan({ STP_ZAI_CLIENT_ID: 'x' }, 'https://h/api/v1/webhooks/zai')).toThrow(
      /STP_ZAI_CLIENT_SECRET.*STP_ZAI_SCOPE.*STP_ZAI_WEBHOOK_SECRET/,
    );
  });

  it('refuses a non-https webhook URL or one that is not the zai route', () => {
    expect(() => buildPlan(env, 'http://h/api/v1/webhooks/zai')).toThrow(/https/);
    expect(() => buildPlan(env, 'https://h/other')).toThrow(/webhooks\/zai/);
  });

  it('refuses a signing key under 32 characters', () => {
    expect(() =>
      buildPlan({ ...env, STP_ZAI_WEBHOOK_SECRET: 'short' }, 'https://h/api/v1/webhooks/zai'),
    ).toThrow(/32/);
  });
});

describe('mask', () => {
  it('hides every secret value in a printed request', () => {
    const printed = JSON.stringify(
      mask({
        grant_type: 'client_credentials',
        client_id: 'client-id-value',
        client_secret: 'client-secret-value',
        scope: 'scope-value',
        secret_key: 'zai-test-secret-0123456789abcdefghijkl',
        access_token: 'tok',
        url: 'https://h',
      }),
    );
    expect(printed).not.toContain('client-secret-value');
    expect(printed).not.toContain('zai-test-secret');
    expect(printed).not.toContain('"tok"');
    expect(printed).toContain('client_credentials');
    expect(printed).toContain('https://h');
  });
});
