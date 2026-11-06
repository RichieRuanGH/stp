import { z } from 'zod';
import { zaiConfigFromEnv, type ZaiConfig } from '@stp/zai-client';
import { parseSecretKey } from '../common/crypto/secret-box';

/**
 * Environment configuration, checked once at startup.
 *
 * The guide (section 1): "App refuses to start on missing or bad config." Everything the API
 * reads from the environment is declared here and nowhere else, so `process.env` is touched in
 * exactly one place and a missing variable is a failed start rather than a failed deposit.
 */
/** An optional string where an empty or blank value means "not set". */
const blankToUndefined = z
  .string()
  .optional()
  .transform((v) => (v === undefined || v.trim() === '' ? undefined : v.trim()));

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),

  /**
   * Checked for shape only, never parsed into parts here — `pg` owns that. The two accepted
   * schemes are the ones `pg` recognises; anything else (a MySQL URL, an HTTP URL, a bare
   * host) would otherwise surface as a connection error a long way from the typo.
   */
  DATABASE_URL: z
    .string()
    .min(1)
    .refine((v) => /^postgres(ql)?:\/\//.test(v), 'must start with postgres:// or postgresql://'),

  /**
   * Upper bound on pooled connections. The default is deliberately small: this API shares one
   * PostgreSQL instance with the old Express system, and an oversized pool starves it.
   */
  DB_POOL_MAX: z
    .string()
    .optional()
    .default('10')
    .refine((v) => /^[1-9][0-9]*$/.test(v), 'must be a whole number above zero')
    .transform(Number),

  /**
   * The secret mixed into every password hash, on top of the per-password salt.
   *
   * Required, never defaulted. A default would be the same on every install, which is the one
   * property a pepper must not have; and starting with a DIFFERENT pepper silently invalidates
   * every stored password, so the app must refuse to start rather than guess.
   *
   * It comes from the environment at runtime and never from code, `.env.example`, tests or
   * logs (`CLAUDE.md`, and the guide section 11).
   */
  AUTH_PEPPER: z.string().refine((v) => v.length >= 32, 'must be at least 32 characters'),

  /** The session cookie's name. Changing it signs everyone out, which is sometimes the point. */
  SESSION_COOKIE_NAME: z.string().optional().default('stp_session'),

  /**
   * 3100, not the guide's 3000: the old Express system already holds 3000 in Docker on this
   * machine, and the two have to run side by side.
   */
  PORT: z
    .string()
    .optional()
    .default('3100')
    .refine((v) => /^[1-9][0-9]*$/.test(v) && Number(v) <= 65535, 'must be a port number')
    .transform(Number),

  /**
   * The single origin allowed to call this API with credentials. A wildcard cannot be used
   * with `credentials: true`, and the session cookie is the credential.
   */
  CORS_ORIGIN: z.string().optional().default('http://localhost:5173'),

  /**
   * Whether this process runs the match engine on a schedule.
   *
   * On by default, because a deposit that nothing picks up sits in NEW forever and the
   * pipeline only looks like it works. Off in tests, where a run firing in the middle of a
   * test would claim that test's deposits. It is also the switch for running the API as
   * several instances with only one of them scheduling, should that ever be wanted — the
   * claim is safe either way (`FOR UPDATE SKIP LOCKED`), so this is about noise, not safety.
   */
  MATCH_ENGINE_ENABLED: z
    .string()
    .optional()
    .refine((v) => v === undefined || v === 'true' || v === 'false', "must be 'true' or 'false'"),

  /**
   * Whether `/api/docs` (the OpenAPI document and its reading page) is served.
   *
   * On by default outside production, off in production unless asked for: the document lists
   * every route and its rules, which helps a developer and a demo and is nothing a public
   * deployment should hand out unasked.
   */
  API_DOCS_ENABLED: z
    .string()
    .optional()
    .refine((v) => v === undefined || v === 'true' || v === 'false', "must be 'true' or 'false'"),

  /**
   * RooRooEx (Integral). `mock` by default, so nothing reaches a real ledger by accident; `http`
   * needs every credential below, and refuses to start without them.
   */
  ROOROO_EX_MODE: z.enum(['mock', 'http']).default('mock'),
  /**
   * Base64 of 32 random bytes (`pnpm secret:key`): the key the stored RooRooEx password and
   * authenticator seed are sealed with. The connection itself (URL, organisation, user, those two
   * secrets) is entered on the console's RooRooEx page and kept in the database, not here.
   */
  SECRET_BOX_KEY: z.string().optional(),
  ROOROO_EX_TIMEOUT_MS: z
    .string()
    .optional()
    .default('10000')
    .refine((v) => /^[1-9][0-9]*$/.test(v), 'must be a whole number above zero')
    .transform(Number),
  /**
   * Our currency spelling → Integral's code, as JSON: `{"USDT_TRX":"USDT","AUD":"AUD"}`. A
   * deposit in a currency missing here is not credited; it goes to Waiting Confirm.
   */
  ROOROO_EX_CURRENCY_MAP: z
    .string()
    .optional()
    .default('{}')
    .transform((v, ctx) => {
      try {
        const parsed: unknown = JSON.parse(v);
        if (
          parsed &&
          typeof parsed === 'object' &&
          !Array.isArray(parsed) &&
          Object.values(parsed).every((x) => typeof x === 'string' && x.trim() !== '')
        ) {
          return parsed as Record<string, string>;
        }
      } catch {
        // Reported below.
      }
      ctx.addIssue({ code: 'custom', message: 'must be a JSON object of currency → code strings' });
      return z.NEVER;
    }),
  ROOROO_EX_MOCK_SCENARIO: z
    .enum(['success', 'reject', 'unknown', 'unconfirmed', 'mismatch', 'not-sent'])
    .default('success'),
  /**
   * The key Zai signs webhooks with (`Webhooks-signature`). Zai accepts only a key of at least 32
   * ASCII bytes, so the same rule is applied here. Absent or empty means webhooks from Zai are
   * answered 503 until it is set: refusing is safer than accepting unsigned deposits.
   *
   * Never logged: the validation message names the variable, not the value.
   */
  ZAI_WEBHOOK_SECRET: z
    .string()
    .optional()
    .transform((v) => (v === undefined || v.trim() === '' ? undefined : v.trim()))
    .refine(
      (v) => v === undefined || /^[\x20-\x7e]{32,}$/.test(v),
      'must be at least 32 printable ASCII characters',
    ),
  /**
   * The Zai API connection (`@stp/zai-client`). The three credentials go together: all set, or
   * none (then Zai calls are unavailable and the console says so). The addresses default to
   * pre-live; production addresses must be set explicitly. Never logged.
   */
  ZAI_CLIENT_ID: blankToUndefined,
  ZAI_CLIENT_SECRET: blankToUndefined,
  ZAI_SCOPE: blankToUndefined,
  ZAI_AUTH_URL: blankToUndefined,
  ZAI_API_URL: blankToUndefined,
  ZAI_WEBHOOKS_API_URL: blankToUndefined,
  ZAI_TIMEOUT_MS: blankToUndefined.refine(
    (v) => v === undefined || /^[1-9][0-9]*$/.test(v),
    'must be a whole number of milliseconds',
  ),
  /** How far a webhook's signed timestamp may be from our clock, in seconds. */
  WEBHOOK_TOLERANCE_SECONDS: z
    .string()
    .optional()
    .default('300')
    .refine(
      (v) => /^[1-9][0-9]*$/.test(v) && Number(v) >= 30 && Number(v) <= 3600,
      'must be a whole number of seconds from 30 to 3600',
    )
    .transform(Number),
});

export interface RooRooExConfig {
  readonly mode: 'mock' | 'http';
  /** The key stored secrets are sealed with; empty when not set. Never logged. */
  readonly secretBoxKey: string;
  readonly timeoutMs: number;
  readonly currencyMap: Readonly<Record<string, string>>;
  readonly mockScenario: 'success' | 'reject' | 'unknown' | 'unconfirmed' | 'mismatch' | 'not-sent';
}

export interface AppConfig {
  readonly nodeEnv: 'development' | 'test' | 'production';
  readonly databaseUrl: string;
  readonly dbPoolMax: number;
  readonly authPepper: string;
  readonly sessionCookieName: string;
  readonly port: number;
  readonly corsOrigin: string;
  readonly matchEngineEnabled: boolean;
  readonly apiDocsEnabled: boolean;
  readonly roorooEx: RooRooExConfig;
  /** Null when no `ZAI_CLIENT_*` credentials are set. */
  readonly zai: ZaiConfig | null;
  readonly webhooks: {
    /** Null when `ZAI_WEBHOOK_SECRET` is not set. */
    readonly zaiSecret: string | null;
    /**
     * Signing keys a channel has of its own, by channel code, current first: from
     * `WEBHOOK_SECRET_<CODE>` (comma separated, so a key can be rotated with the old one still
     * accepted) and, for Zai, `ZAI_WEBHOOK_SECRET`. Read keys through `webhookSecretsFor`.
     */
    readonly secrets: Readonly<Record<string, readonly string[]>>;
    /** From `WEBHOOK_SECRET`: the keys of every channel that has none of its own. */
    readonly sharedSecrets: readonly string[];
    readonly toleranceSeconds: number;
  };
}

/**
 * The keys a webhook from `channelCode` may be signed with, current first; empty means the channel
 * has no key and must refuse webhooks.
 *
 * A channel's own key wins. Only a channel with none of its own uses the shared one, so setting a
 * key for one channel never changes what another accepts.
 */
export function webhookSecretsFor(
  webhooks: Pick<AppConfig['webhooks'], 'secrets' | 'sharedSecrets'>,
  channelCode: string,
): readonly string[] {
  return webhooks.secrets[channelCode] ?? webhooks.sharedSecrets;
}

/**
 * Webhook signing keys by naming convention, so a new channel needs no code or schema change:
 * `WEBHOOK_SECRET_<CODE>` for one channel, `WEBHOOK_SECRET` for all the others. A value may list
 * several keys, comma separated, current first. `ZAI_WEBHOOK_SECRET` (validated above) is
 * Zai's own key and goes first. A bad key is reported by variable name, never by value.
 */
function webhookSecretsFromEnv(
  env: NodeJS.ProcessEnv,
  zaiSecret: string | undefined,
): Pick<AppConfig['webhooks'], 'secrets' | 'sharedSecrets'> {
  const keysOf = (v: string | undefined): string[] =>
    (v ?? '')
      .split(',')
      .map((k) => k.trim())
      .filter((k) => k !== '');
  const problems: string[] = [];
  const read = (name: string): string[] => {
    const keys = keysOf(env[name]);
    if (keys.some((k) => !/^[\x20-\x7e]{16,}$/.test(k))) {
      problems.push(`${name}: every key must be at least 16 printable ASCII characters`);
      return [];
    }
    return keys;
  };

  const secrets: Record<string, string[]> = {};
  for (const name of Object.keys(env)) {
    const code = /^WEBHOOK_SECRET_(.+)$/.exec(name)?.[1];
    if (code === undefined) continue;
    if (!/^[A-Z][A-Z0-9_]*$/.test(code)) {
      problems.push(`${name}: the channel code must be upper-case letters, digits and underscores`);
      continue;
    }
    const keys = read(name);
    if (keys.length > 0) secrets[code] = keys;
  }
  const sharedSecrets = read('WEBHOOK_SECRET');
  if (problems.length > 0) {
    throw new Error(`Invalid environment configuration — ${problems.sort().join('; ')}`);
  }
  if (zaiSecret !== undefined) secrets['ZAI'] = [zaiSecret, ...(secrets['ZAI'] ?? [])];
  return { secrets, sharedSecrets };
}

/** Injection token. `AppConfig` is an interface, so it cannot be a Nest provider by itself. */
export const APP_CONFIG = 'APP_CONFIG';

/**
 * Validates an environment and returns the config, or throws listing every problem at once.
 *
 * The error names the offending variables but never shows their values: `DATABASE_URL`
 * carries the database password and `AUTH_PEPPER` is a secret, and this message reaches logs
 * and terminals.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const result = schema
    .superRefine((v, ctx) => {
      const creds = [v.ZAI_CLIENT_ID, v.ZAI_CLIENT_SECRET, v.ZAI_SCOPE];
      if (creds.some((c) => c !== undefined) && creds.some((c) => c === undefined)) {
        ctx.addIssue({
          code: 'custom',
          path: ['ZAI_CLIENT_ID'],
          message: 'ZAI_CLIENT_ID, ZAI_CLIENT_SECRET and ZAI_SCOPE must be set together',
        });
      }
    })
    .superRefine((v, ctx) => {
      if (v.ROOROO_EX_MODE !== 'http') return;
      // `http` opens stored secrets, so it needs a key that works, and says so at startup.
      try {
        parseSecretKey(v.SECRET_BOX_KEY ?? '');
      } catch {
        ctx.addIssue({
          code: 'custom',
          path: ['SECRET_BOX_KEY'],
          message: 'required when ROOROO_EX_MODE is http: base64 of 32 bytes (pnpm secret:key)',
        });
      }
    })
    .safeParse(env);
  if (!result.success) {
    const problems = result.error.issues
      .map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`)
      .sort()
      .join('; ');
    throw new Error(`Invalid environment configuration — ${problems}`);
  }
  const d = result.data;
  return {
    nodeEnv: d.NODE_ENV,
    databaseUrl: d.DATABASE_URL,
    dbPoolMax: d.DB_POOL_MAX,
    authPepper: d.AUTH_PEPPER,
    sessionCookieName: d.SESSION_COOKIE_NAME,
    port: d.PORT,
    corsOrigin: d.CORS_ORIGIN,
    // Default by environment rather than a flat `true`: a test that forgets to turn it off
    // would be racing the engine for its own deposits.
    matchEngineEnabled: d.MATCH_ENGINE_ENABLED
      ? d.MATCH_ENGINE_ENABLED === 'true'
      : d.NODE_ENV !== 'test',
    apiDocsEnabled: d.API_DOCS_ENABLED
      ? d.API_DOCS_ENABLED === 'true'
      : d.NODE_ENV !== 'production',
    roorooEx: {
      mode: d.ROOROO_EX_MODE,
      secretBoxKey: d.SECRET_BOX_KEY ?? '',
      timeoutMs: d.ROOROO_EX_TIMEOUT_MS,
      currencyMap: d.ROOROO_EX_CURRENCY_MAP,
      mockScenario: d.ROOROO_EX_MOCK_SCENARIO,
    },
    zai:
      d.ZAI_CLIENT_ID === undefined
        ? null
        : zaiConfigFromEnv({
            ZAI_CLIENT_ID: d.ZAI_CLIENT_ID,
            ZAI_CLIENT_SECRET: d.ZAI_CLIENT_SECRET,
            ZAI_SCOPE: d.ZAI_SCOPE,
            ZAI_AUTH_URL: d.ZAI_AUTH_URL,
            ZAI_API_URL: d.ZAI_API_URL,
            ZAI_WEBHOOKS_API_URL: d.ZAI_WEBHOOKS_API_URL,
            ZAI_TIMEOUT_MS: d.ZAI_TIMEOUT_MS,
          }),
    webhooks: {
      zaiSecret: d.ZAI_WEBHOOK_SECRET ?? null,
      ...webhookSecretsFromEnv(env, d.ZAI_WEBHOOK_SECRET),
      toleranceSeconds: d.WEBHOOK_TOLERANCE_SECONDS,
    },
  };
}
