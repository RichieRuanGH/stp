import { randomBytes } from 'node:crypto';
import { loadConfig } from './app-config';

/**
 * The guide's rule: "App refuses to start on missing or bad config." A service that starts
 * with a missing DATABASE_URL and fails on the first request is worse than one that never
 * starts, because the failure shows up as a broken deposit rather than a failed deploy.
 */
const VALID = {
  NODE_ENV: 'test',
  DATABASE_URL: 'postgres://stp_user:pw@localhost:5433/stp_db',
  AUTH_PEPPER: 'p'.repeat(32),
} as const;

describe('loadConfig: the API documentation', () => {
  // `/api/docs` lists every route and its rules. Useful to a developer and to a demo, and
  // nothing a public deployment should hand out unasked.
  it('serves it outside production', () => {
    expect(loadConfig({ ...VALID, NODE_ENV: 'development' }).apiDocsEnabled).toBe(true);
    expect(loadConfig({ ...VALID, NODE_ENV: 'test' }).apiDocsEnabled).toBe(true);
  });

  it('does not serve it in production unless asked to', () => {
    expect(loadConfig({ ...VALID, NODE_ENV: 'production' }).apiDocsEnabled).toBe(false);
    expect(
      loadConfig({ ...VALID, NODE_ENV: 'production', API_DOCS_ENABLED: 'true' }).apiDocsEnabled,
    ).toBe(true);
  });

  it('refuses a value that is not true or false', () => {
    expect(() => loadConfig({ ...VALID, API_DOCS_ENABLED: 'yes' })).toThrow(/API_DOCS_ENABLED/);
  });
});

describe('loadConfig', () => {
  it('reads the database URL and keeps it whole', () => {
    expect(loadConfig(VALID).databaseUrl).toBe('postgres://stp_user:pw@localhost:5433/stp_db');
  });

  it('refuses to start when DATABASE_URL is missing, and names it', () => {
    expect(() => loadConfig({ NODE_ENV: 'test', AUTH_PEPPER: 'p'.repeat(32) })).toThrow(
      /DATABASE_URL/,
    );
  });

  it('refuses to start without a password pepper', () => {
    /**
     * The pepper is mixed into every password hash. Starting without one would produce hashes
     * nobody can verify afterwards, and starting with a DIFFERENT one silently invalidates
     * every existing password — so it is required rather than defaulted.
     */
    const { AUTH_PEPPER: _drop, ...rest } = VALID;
    expect(() => loadConfig(rest)).toThrow(/AUTH_PEPPER/);
  });

  it('refuses a pepper short enough to be guessed', () => {
    expect(() => loadConfig({ ...VALID, AUTH_PEPPER: 'short' })).toThrow(/AUTH_PEPPER/);
  });

  it('never puts the pepper in the error, since it is a secret', () => {
    let message = '';
    try {
      loadConfig({ ...VALID, AUTH_PEPPER: 'p'.repeat(32), NODE_ENV: 'prod' });
    } catch (e) {
      message = e instanceof Error ? e.message : String(e);
    }
    expect(message).not.toContain('p'.repeat(32));
  });

  it('defaults the port, the cookie name and the allowed origin', () => {
    const config = loadConfig(VALID);
    // 3100 because the old Express system holds 3000 on the development machine.
    expect(config.port).toBe(3100);
    expect(config.sessionCookieName).toBe('stp_session');
    expect(config.corsOrigin).toBe('http://localhost:5173');
  });

  it('refuses a port that is not a port', () => {
    for (const bad of ['0', '70000', 'http', '-1']) {
      expect(() => loadConfig({ ...VALID, PORT: bad })).toThrow(/PORT/);
    }
  });

  it('refuses a DATABASE_URL that is not a PostgreSQL URL', () => {
    // A copy-pasted MySQL or HTTP URL would otherwise reach `pg` and fail later, far from
    // the mistake.
    expect(() => loadConfig({ ...VALID, DATABASE_URL: 'mysql://x@localhost/y' })).toThrow(
      /DATABASE_URL/,
    );
  });

  it('refuses an empty DATABASE_URL, which is how an unset variable usually arrives', () => {
    expect(() => loadConfig({ ...VALID, DATABASE_URL: '' })).toThrow(/DATABASE_URL/);
  });

  it('defaults the pool size, and accepts an override as a number', () => {
    expect(loadConfig(VALID).dbPoolMax).toBe(10);
    expect(loadConfig({ ...VALID, DB_POOL_MAX: '4' }).dbPoolMax).toBe(4);
  });

  it('refuses a pool size that is not a positive whole number', () => {
    for (const bad of ['0', '-1', '2.5', 'many', '']) {
      expect(() => loadConfig({ ...VALID, DB_POOL_MAX: bad })).toThrow(/DB_POOL_MAX/);
    }
  });

  it('refuses an unknown NODE_ENV rather than guessing which it meant', () => {
    expect(() => loadConfig({ ...VALID, NODE_ENV: 'prod' })).toThrow(/NODE_ENV/);
  });

  it('defaults NODE_ENV to development', () => {
    expect(
      loadConfig({ DATABASE_URL: VALID.DATABASE_URL, AUTH_PEPPER: VALID.AUTH_PEPPER }).nodeEnv,
    ).toBe('development');
  });

  it('reports every problem at once, so one restart finds them all', () => {
    const run = () => loadConfig({ NODE_ENV: 'prod', DB_POOL_MAX: 'x' });
    expect(run).toThrow(/NODE_ENV/);
    expect(run).toThrow(/DATABASE_URL/);
    expect(run).toThrow(/DB_POOL_MAX/);
    expect(run).toThrow(/AUTH_PEPPER/);
  });

  it('never puts the database URL in the error, since it carries the password', () => {
    // The message goes to logs and to a terminal someone may paste into a ticket.
    const url = 'postgres://stp_user:s3cret-pw@localhost:5433/stp_db';
    let message = '';
    try {
      loadConfig({ DATABASE_URL: url, NODE_ENV: 'prod', AUTH_PEPPER: VALID.AUTH_PEPPER });
    } catch (e) {
      message = e instanceof Error ? e.message : String(e);
    }
    expect(message).not.toContain('s3cret-pw');
    expect(message).not.toContain(url);
  });
});

describe('loadConfig: RooRooEx', () => {
  const key = randomBytes(32).toString('base64');

  it('is a mock unless told otherwise, and needs no key then', () => {
    const c = loadConfig(VALID).roorooEx;
    expect(c.mode).toBe('mock');
    expect(c.secretBoxKey).toBe('');
  });

  it('needs a working key in http mode, and says which variable, never its value', () => {
    for (const bad of [undefined, '', 'short', randomBytes(16).toString('base64')]) {
      let message = '';
      try {
        loadConfig({ ...VALID, ROOROO_EX_MODE: 'http', SECRET_BOX_KEY: bad });
      } catch (e) {
        message = e instanceof Error ? e.message : String(e);
      }
      expect(message).toMatch(/SECRET_BOX_KEY/);
      if (bad) expect(message).not.toContain(bad);
    }
  });

  it('keeps the key it was given, for opening stored secrets', () => {
    const c = loadConfig({ ...VALID, ROOROO_EX_MODE: 'http', SECRET_BOX_KEY: key }).roorooEx;
    expect(c.mode).toBe('http');
    expect(c.secretBoxKey).toBe(key);
  });
});
