import { DEFAULT_TIMEOUT_MS, type ZaiConfig } from './config';
import { ZaiAuthError } from './errors';

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

/** Renew this long before Zai's stated expiry, so a token never dies mid-request. */
const EXPIRY_MARGIN_MS = 60_000;
/** Used when Zai gives no `expires_in`. Zai's tokens last an hour. */
const FALLBACK_LIFETIME_MS = 10 * 60_000;

/**
 * Fetches and caches the OAuth2 client-credentials token.
 *
 * One token is shared by every call; concurrent callers wait on a single in-flight request
 * rather than each asking Zai for another. `invalidate()` drops the cache, for a 401.
 */
export class ZaiTokenProvider {
  private cached: { readonly token: string; readonly expiresAt: number } | null = null;
  private inFlight: Promise<string> | null = null;

  constructor(
    private readonly config: Pick<
      ZaiConfig,
      'clientId' | 'clientSecret' | 'scope' | 'authUrl' | 'timeoutMs'
    >,
    private readonly fetchImpl: FetchLike,
    private readonly now: () => number = Date.now,
  ) {}

  async getToken(): Promise<string> {
    if (this.cached && this.cached.expiresAt > this.now()) return this.cached.token;
    this.inFlight ??= this.request().finally(() => {
      this.inFlight = null;
    });
    return this.inFlight;
  }

  invalidate(): void {
    this.cached = null;
  }

  private async request(): Promise<string> {
    let res: Response;
    try {
      res = await this.fetchImpl(this.config.authUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({
          grant_type: 'client_credentials',
          client_id: this.config.clientId,
          client_secret: this.config.clientSecret,
          scope: this.config.scope,
        }),
        signal: AbortSignal.timeout(this.config.timeoutMs ?? DEFAULT_TIMEOUT_MS),
      });
    } catch {
      throw new ZaiAuthError('Zai token endpoint could not be reached', null);
    }
    const body: unknown = await res.json().catch(() => null);
    const token =
      body && typeof body === 'object' ? (body as Record<string, unknown>)['access_token'] : null;
    if (!res.ok || typeof token !== 'string' || token === '') {
      // Never echo the body: some token errors repeat the submitted client id.
      throw new ZaiAuthError(
        `Zai refused the credentials or the scope (token endpoint answered ${res.status})`,
        res.status,
      );
    }
    const expiresIn = (body as Record<string, unknown>)['expires_in'];
    const lifetimeMs =
      typeof expiresIn === 'number' && expiresIn > 0 ? expiresIn * 1000 : FALLBACK_LIFETIME_MS;
    this.cached = {
      token,
      expiresAt: this.now() + Math.max(lifetimeMs - EXPIRY_MARGIN_MS, 0),
    };
    return token;
  }
}
