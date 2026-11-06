/**
 * Registers our webhook with Zai's pre-live environment.
 *
 *     pnpm zai:prelive-setup -- --webhook-url https://<host>/api/v1/webhooks/zai          (dry run)
 *     pnpm zai:prelive-setup -- --webhook-url https://<host>/api/v1/webhooks/zai --apply  (sends)
 *
 * `--name <text>` is the webhook's description in Zai (default `stp_dev`).
 *
 * Reads STP_ZAI_* from the environment (the wrapper script loads them from the repo-root .env).
 * Prints what it is doing and the status of each call; never a token, key or credential.
 * A development tool, not part of the service.
 */

export const DEFAULT_AUTH_URL = 'https://au-0000.sandbox.auth.assemblypay.com/tokens';
/**
 * The Webhooks API lives on its own host, not on the core API's (`test.api.promisepay.com`, which
 * answers 404 for these paths). Only webhook calls use this address.
 */
export const DEFAULT_WEBHOOKS_API_URL = 'https://sandbox.au-0000.api.assemblypay.com';

const REQUIRED = [
  'STP_ZAI_CLIENT_ID',
  'STP_ZAI_CLIENT_SECRET',
  'STP_ZAI_SCOPE',
  'STP_ZAI_WEBHOOK_SECRET',
] as const;

const SECRET_FIELDS = new Set([
  'client_id',
  'client_secret',
  'scope',
  'secret_key',
  'access_token',
]);

export interface Plan {
  readonly authUrl: string;
  readonly webhooksApiUrl: string;
  readonly webhookUrl: string;
  readonly name: string;
  readonly clientId: string;
  readonly clientSecret: string;
  readonly scope: string;
  readonly signingKey: string;
}

type Env = Readonly<Record<string, string | undefined>>;

export function buildPlan(env: Env, webhookUrl: string, name = 'stp_dev'): Plan {
  const value = (name: string): string => env[name]?.trim() ?? '';
  const missing = REQUIRED.filter((name) => value(name) === '');
  if (missing.length > 0) throw new Error(`missing in the environment: ${missing.join(', ')}`);
  if (!webhookUrl.startsWith('https://')) throw new Error('--webhook-url must start with https://');
  if (!webhookUrl.endsWith('/api/v1/webhooks/zai')) {
    throw new Error('--webhook-url must end with /api/v1/webhooks/zai');
  }
  const signingKey = value('STP_ZAI_WEBHOOK_SECRET');
  if (!/^[\x20-\x7e]{32,}$/.test(signingKey)) {
    throw new Error('STP_ZAI_WEBHOOK_SECRET must be at least 32 printable ASCII characters');
  }
  return {
    authUrl: value('STP_ZAI_AUTH_URL') || DEFAULT_AUTH_URL,
    webhooksApiUrl: (value('STP_ZAI_WEBHOOKS_API_URL') || DEFAULT_WEBHOOKS_API_URL).replace(
      /\/+$/,
      '',
    ),
    webhookUrl,
    name,
    clientId: value('STP_ZAI_CLIENT_ID'),
    clientSecret: value('STP_ZAI_CLIENT_SECRET'),
    scope: value('STP_ZAI_SCOPE'),
    signingKey,
  };
}

/** A copy of a request body that is safe to print. */
export function mask(body: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(body).map(([k, v]) => [k, SECRET_FIELDS.has(k) ? '********' : v]),
  );
}

interface CallResult {
  readonly status: number;
  readonly json: unknown;
}

async function call(
  apply: boolean,
  label: string,
  method: string,
  url: string,
  body: Record<string, unknown> | undefined,
  token?: string,
): Promise<CallResult | null> {
  console.log(`${label}: ${method} ${url}`);
  if (body) console.log(`  body: ${JSON.stringify(mask(body))}`);
  if (!apply) return null;
  const res = await fetch(url, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const json: unknown = await res.json().catch(() => null);
  console.log(`  -> ${res.status}`);
  return { status: res.status, json };
}

function field(value: unknown, key: string): unknown {
  return value && typeof value === 'object' ? (value as Record<string, unknown>)[key] : undefined;
}

/**
 * The id of the existing `transactions` webhook, `null` if there is none, `undefined` if the
 * response is not in a shape this script knows (it then stops rather than guess).
 */
function findTransactionsWebhook(json: unknown): string | null | undefined {
  const list = Array.isArray(json) ? json : (field(json, 'webhooks') ?? field(json, 'data'));
  if (!Array.isArray(list)) return undefined;
  for (const item of list) {
    const id = field(item, 'id');
    if (field(item, 'object_type') === 'transactions' && typeof id === 'string') return id;
  }
  return null;
}

export async function main(argv: readonly string[]): Promise<void> {
  const at = argv.indexOf('--webhook-url');
  const webhookUrl = at >= 0 ? (argv[at + 1] ?? '') : '';
  const nameAt = argv.indexOf('--name');
  const apply = argv.includes('--apply');
  const plan = buildPlan(process.env, webhookUrl, nameAt >= 0 ? argv[nameAt + 1] : undefined);
  console.log(apply ? 'APPLY: sending to Zai pre-live' : 'DRY RUN: nothing is sent (add --apply)');

  const tokenRes = await call(apply, '1 token', 'POST', plan.authUrl, {
    grant_type: 'client_credentials',
    client_id: plan.clientId,
    client_secret: plan.clientSecret,
    scope: plan.scope,
  });
  const token = apply ? field(tokenRes?.json, 'access_token') : 'dry-run';
  if (apply && (tokenRes?.status !== 200 || typeof token !== 'string')) {
    throw new Error('could not get a token; check the credentials, the scope and STP_ZAI_AUTH_URL');
  }
  const bearer = String(token);

  const key = await call(
    apply,
    '2 signing key',
    'POST',
    `${plan.webhooksApiUrl}/webhooks/secret_key`,
    { secret_key: plan.signingKey },
    bearer,
  );
  if (apply && (key?.status ?? 0) >= 300) throw new Error('Zai refused the signing key');

  const list = await call(
    apply,
    '3 existing webhooks',
    'GET',
    `${plan.webhooksApiUrl}/webhooks`,
    undefined,
    bearer,
  );
  const existing = apply ? findTransactionsWebhook(list?.json) : null;
  if (apply && list && list.status < 300 && existing === undefined) {
    const shape = list.json && typeof list.json === 'object' ? Object.keys(list.json) : [];
    throw new Error(`unexpected list response; top-level keys: ${shape.join(', ') || '(none)'}`);
  }

  let last: CallResult | null;
  if (existing) {
    last = await call(
      apply,
      `4 update webhook ${existing}`,
      'PATCH',
      `${plan.webhooksApiUrl}/webhooks/${existing}`,
      { url: plan.webhookUrl, description: plan.name, enabled: true },
      bearer,
    );
  } else {
    last = await call(
      apply,
      '4 create webhook',
      'POST',
      `${plan.webhooksApiUrl}/webhooks`,
      {
        url: plan.webhookUrl,
        description: plan.name,
        object_type: 'transactions',
        enabled: true,
      },
      bearer,
    );
  }
  if (apply && (last?.status ?? 0) >= 300)
    throw new Error('Zai refused the webhook (see the status above)');
  console.log('done');
}

if (require.main === module) {
  main(process.argv.slice(2)).catch((e: unknown) => {
    console.error(`error: ${e instanceof Error ? e.message : 'failed'}`);
    process.exit(1);
  });
}
