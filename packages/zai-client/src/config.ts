/**
 * Everything the client needs to reach Zai. Plain data: the package reads no environment of its
 * own, so a caller builds this from whatever it has (env, a database row, a vault).
 *
 * Zai spreads its API over three addresses, and each call goes to exactly one of them:
 *
 *   authUrl          the token endpoint
 *   coreApiUrl       the core API: users, wallet accounts, items, transactions, bank accounts
 *   platformApiUrl   the newer APIs: virtual accounts, PayIDs, supplementary data, webhooks
 */
export interface ZaiConfig {
  readonly clientId: string;
  readonly clientSecret: string;
  /** Encodes the platform (marketplace) the token is for. Not a per-API permission list. */
  readonly scope: string;
  readonly authUrl: string;
  readonly coreApiUrl: string;
  readonly platformApiUrl: string;
  /** Per HTTP call, token requests included. Defaults to 15 000. */
  readonly timeoutMs?: number;
}

/**
 * The pre-live (sandbox) addresses. Production addresses are deliberately not guessed here: pass
 * them explicitly, from Zai's onboarding, when going live.
 */
export const ZAI_PRELIVE_URLS = {
  authUrl: 'https://au-0000.sandbox.auth.assemblypay.com/tokens',
  coreApiUrl: 'https://test.api.promisepay.com',
  platformApiUrl: 'https://sandbox.au-0000.api.assemblypay.com',
} as const;

export const DEFAULT_TIMEOUT_MS = 15_000;

export class ZaiConfigError extends Error {
  override readonly name = 'ZaiConfigError';
}

/**
 * Builds a config from environment-style variables: `<prefix>CLIENT_ID`, `_CLIENT_SECRET`,
 * `_SCOPE`, and the optional `_AUTH_URL`, `_API_URL` (core), `_WEBHOOKS_API_URL` (platform) and
 * `_TIMEOUT_MS`. Missing addresses fall back to pre-live. Throws `ZaiConfigError` naming every
 * missing variable, never a value.
 */
export function zaiConfigFromEnv(
  env: Readonly<Record<string, string | undefined>>,
  prefix = 'ZAI_',
): ZaiConfig {
  const read = (name: string): string => env[`${prefix}${name}`]?.trim() ?? '';
  const missing = ['CLIENT_ID', 'CLIENT_SECRET', 'SCOPE'].filter((n) => read(n) === '');
  if (missing.length > 0) {
    throw new ZaiConfigError(`missing: ${missing.map((n) => `${prefix}${n}`).join(', ')}`);
  }
  const timeout = read('TIMEOUT_MS');
  if (timeout !== '' && !/^[1-9][0-9]*$/.test(timeout)) {
    throw new ZaiConfigError(`${prefix}TIMEOUT_MS must be a whole number of milliseconds`);
  }
  return {
    clientId: read('CLIENT_ID'),
    clientSecret: read('CLIENT_SECRET'),
    scope: read('SCOPE'),
    authUrl: read('AUTH_URL') || ZAI_PRELIVE_URLS.authUrl,
    coreApiUrl: read('API_URL') || ZAI_PRELIVE_URLS.coreApiUrl,
    platformApiUrl: read('WEBHOOKS_API_URL') || ZAI_PRELIVE_URLS.platformApiUrl,
    ...(timeout !== '' ? { timeoutMs: Number(timeout) } : {}),
  };
}

/** Strips trailing slashes so `base + path` never doubles one. */
export function trimBase(url: string): string {
  return url.replace(/\/+$/, '');
}
