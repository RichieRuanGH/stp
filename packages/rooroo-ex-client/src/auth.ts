import type { OtpProvider } from './totp';

export interface Credentials {
  /** The organisation the broker user signs in to (Integral's `org`). */
  readonly org: string;
  readonly user: string;
  readonly password: string;
}

export interface HttpOptions {
  readonly baseUrl: string;
  readonly timeoutMs: number;
  readonly fetch: typeof fetch;
}

/** Thrown when signing in fails. The message never carries a credential or a code. */
export class SignInError extends Error {
  override readonly name = 'SignInError';
}

/**
 * Integral's own words for why it refused, as `, status ERROR, errorCode X`. Both are codes, never
 * the credentials or the OTP, so they are safe in a message that reaches logs and the call log.
 */
function answerOf(body: unknown): string {
  if (body === null || typeof body !== 'object') return '';
  const b = body as Record<string, unknown>;
  const part = (name: string) =>
    typeof b[name] === 'string' && b[name] !== ''
      ? `, ${name} ${String(b[name]).slice(0, 120)}`
      : '';
  return `${part('status')}${part('errorCode')}`;
}

/**
 * Where a session token is kept between calls, so that it outlives this process.
 *
 * Integral hands out a token that lives hours, and getting one costs an OTP code. Without a store
 * every restart (and every other instance) signs in again; with one, the token is reused until it
 * is close to expiring. The store is the caller's, and is expected to keep the token SEALED: the
 * client never writes it anywhere itself.
 */
export interface TokenStore {
  /** The stored token and its expiry (epoch ms), or null when there is none. */
  load(): Promise<{ readonly value: string; readonly expiresAt: number } | null>;
  save(value: string, expiresAt: number): Promise<void>;
  clear(): Promise<void>;
}

/** What a sign-in produced. The token itself is never part of what is reported to a person. */
export interface SignInResult {
  readonly expiresAt: Date;
}

/** Refresh this long before the token says it expires, so a call never races the expiry. */
const REFRESH_MARGIN_MS = 5 * 60 * 1000;
/** Assumed lifetime when the token does not say (it is a JWT with `exp` on UAT: 10 hours). */
const FALLBACK_LIFETIME_MS = 60 * 60 * 1000;

/**
 * The broker user's Integral session.
 *
 * Signing in is two calls: user + password + org returns a `verificationToken`; that token plus
 * an OTP returns the session token, in the `Authorization` (or `SSO_TOKEN`) response header. The
 * token is cached until shortly before it expires, and only one sign-in runs at a time — calls
 * arriving meanwhile wait for it rather than starting their own.
 */
export class IntegralSession {
  private token: { value: string; refreshAt: number; expiresAt: number } | null = null;
  private signingIn: Promise<string> | null = null;

  constructor(
    private readonly credentials: Credentials,
    private readonly otp: OtpProvider,
    private readonly http: HttpOptions,
    private readonly now: () => number = Date.now,
    private readonly store: TokenStore | null = null,
  ) {}

  /**
   * A valid session token: the one in memory, else the stored one, else a new sign-in.
   * A store that cannot be read is skipped, never fatal: the cost is one more sign-in.
   */
  async authorization(): Promise<string> {
    if (this.token && this.now() < this.token.refreshAt) return this.token.value;
    this.signingIn ??= this.obtain().finally(() => {
      this.signingIn = null;
    });
    return this.signingIn;
  }

  /** Forgets the token, after the server refused it. The next call signs in again. */
  invalidate(): void {
    this.token = null;
    this.store?.clear().catch(() => undefined);
  }

  /**
   * Signs in now, whatever token is held, and reports when the new one expires. For proving that
   * the saved account and authenticator work: a stored token would otherwise answer for them.
   */
  async signInFresh(): Promise<SignInResult> {
    this.token = null;
    this.signingIn ??= this.signIn().finally(() => {
      this.signingIn = null;
    });
    await this.signingIn;
    const held = this.held();
    if (!held) throw new SignInError('sign-in produced no token');
    return { expiresAt: new Date(held.expiresAt) };
  }

  /** The token held now. A method, so what a sign-in set is not narrowed away by what came before. */
  private held() {
    return this.token;
  }

  private async obtain(): Promise<string> {
    const stored = await this.store?.load().catch(() => null);
    if (stored && this.now() < stored.expiresAt - REFRESH_MARGIN_MS) {
      this.token = {
        value: stored.value,
        refreshAt: stored.expiresAt - REFRESH_MARGIN_MS,
        expiresAt: stored.expiresAt,
      };
      return stored.value;
    }
    return this.signIn();
  }

  private async signIn(): Promise<string> {
    const { org, user, password } = this.credentials;

    const first = await this.post('/admin/sso/login/token/mfa', { user, pass: password, org });
    const verificationToken = (first.body as { verificationToken?: unknown } | null)
      ?.verificationToken;
    if (typeof verificationToken !== 'string' || verificationToken === '') {
      throw new SignInError(`sign-in step 1 failed (HTTP ${first.status}${answerOf(first.body)})`);
    }

    const second = await this.post('/admin/sso/verify/token/MFAToken', {
      org,
      user,
      otp: await this.otp.next(),
      verificationToken,
    });
    const value =
      second.headers.get('authorization') ?? second.headers.get('sso_token') ?? undefined;
    // A refused code still answers HTTP 200, with `status: "ERROR"` and an `errorCode`.
    if (!second.ok || !value) {
      throw new SignInError(
        `sign-in step 2 (OTP) failed (HTTP ${second.status}${answerOf(second.body)})`,
      );
    }

    const expiresAt = this.expiryOf(value);
    this.token = { value, refreshAt: expiresAt - REFRESH_MARGIN_MS, expiresAt };
    // Kept for the next process. Failing to keep it costs a sign-in later and nothing now.
    await this.store?.save(value, expiresAt).catch(() => undefined);
    return value;
  }

  private async post(path: string, body: unknown) {
    const response = await this.http.fetch(`${this.http.baseUrl}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(this.http.timeoutMs),
    });
    const text = await response.text();
    let parsed: unknown = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = null;
    }
    return { ok: response.ok, status: response.status, headers: response.headers, body: parsed };
  }

  /** The token's `exp` when it is a JWT; otherwise an hour from now. */
  private expiryOf(token: string): number {
    const payload = token.split('.')[1];
    if (payload) {
      try {
        const exp = (
          JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
            exp?: unknown;
          }
        ).exp;
        if (typeof exp === 'number') return exp * 1000;
      } catch {
        // Not a JWT after all; fall through.
      }
    }
    return this.now() + FALLBACK_LIFETIME_MS;
  }
}
