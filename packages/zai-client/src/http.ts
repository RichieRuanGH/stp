import { ZaiTokenProvider, type FetchLike } from './auth';
import { DEFAULT_TIMEOUT_MS, trimBase, type ZaiConfig } from './config';
import { ZaiApiError, ZaiNetworkError } from './errors';

/** Which of Zai's API hosts a call goes to. */
export type ZaiHost = 'core' | 'platform';

export interface ZaiRequest {
  readonly method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  readonly host: ZaiHost;
  /**
   * Overrides the address of `host` with a fixed one (no trailing slash needed). For a service that
   * is not one of Zai's two API hosts but takes the same bearer token, such as the pre-live
   * simulators. Nothing in the client itself uses it.
   */
  readonly baseUrl?: string;
  /** Starts with `/`. Path parameters must already be encoded (use `seg`). */
  readonly path: string;
  readonly query?: Readonly<Record<string, string | number | boolean | undefined>>;
  /** Sent as JSON. */
  readonly body?: unknown;
}

/** Encodes one path segment, so an id can never add a slash or a query. */
export function seg(value: string): string {
  return encodeURIComponent(value);
}

/** What Zai answered to a call that succeeded: the HTTP status as well as the body. */
export interface ZaiAnswer<T = unknown> {
  readonly status: number;
  readonly body: T;
}

/**
 * The one place a request is built and sent: bearer token, JSON, timeout, and error mapping.
 *
 * A 401 refreshes the token and sends the call once more; nothing else is retried here. A POST
 * that timed out may have been applied, and whether to resend it is the caller's decision, made
 * with an idempotent key of its own.
 */
export class ZaiHttp {
  private readonly tokens: ZaiTokenProvider;
  private readonly timeoutMs: number;

  constructor(
    private readonly config: ZaiConfig,
    private readonly fetchImpl: FetchLike,
    tokens?: ZaiTokenProvider,
  ) {
    this.tokens = tokens ?? new ZaiTokenProvider(config, fetchImpl);
    this.timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  /** The token, for callers that need to prove the credentials work. */
  getToken(): Promise<string> {
    return this.tokens.getToken();
  }

  async send<T>(req: ZaiRequest): Promise<T> {
    return (await this.sendWithStatus<T>(req)).body;
  }

  /** As `send`, but keeps the HTTP status (Zai answers 201 or 202 where it matters). */
  async sendWithStatus<T>(req: ZaiRequest): Promise<ZaiAnswer<T>> {
    try {
      return await this.attempt<T>(req);
    } catch (e) {
      if (!(e instanceof ZaiApiError) || e.status !== 401) throw e;
      this.tokens.invalidate();
      return this.attempt<T>(req);
    }
  }

  private async attempt<T>(req: ZaiRequest): Promise<ZaiAnswer<T>> {
    const token = await this.tokens.getToken();
    const base = trimBase(
      req.baseUrl ?? (req.host === 'core' ? this.config.coreApiUrl : this.config.platformApiUrl),
    );
    const url = new URL(base + req.path);
    for (const [key, value] of Object.entries(req.query ?? {})) {
      if (value !== undefined) url.searchParams.set(key, String(value));
    }

    let res: Response;
    try {
      res = await this.fetchImpl(url.toString(), {
        method: req.method,
        headers: {
          authorization: `Bearer ${token}`,
          accept: 'application/json',
          ...(req.body !== undefined ? { 'content-type': 'application/json' } : {}),
        },
        ...(req.body !== undefined ? { body: JSON.stringify(req.body) } : {}),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (e) {
      const timedOut = e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError');
      throw new ZaiNetworkError(req.method, req.path, timedOut);
    }

    const text = await res.text();
    let body: unknown = null;
    if (text !== '') {
      try {
        body = JSON.parse(text);
      } catch {
        body = null;
      }
    }
    if (!res.ok) {
      const errors =
        body && typeof body === 'object' && 'errors' in body
          ? (body as Record<string, unknown>)['errors']
          : (body ?? undefined);
      throw new ZaiApiError(res.status, req.method, req.path, errors);
    }
    return { status: res.status, body: body as T };
  }
}
