import { randomUUID } from 'node:crypto';
import {
  closeTestDatabase,
  DEV_ADMIN_ID,
  DEV_OPERATOR_ID,
  requireDevSeed,
  testConfig,
  testDatabase,
  uniqueId,
} from '../../../test/db-harness';
import { AuditService } from '../../common/audit/audit.service';
import { SYSTEM_USER_ID } from '../../common/db/db';
import { ApiError } from '../../common/db/pg-errors';
import { AuthService } from './auth.service';
import { PasswordService } from './password.service';

const db = testDatabase();
const config = testConfig();
const audit = new AuditService();
const auth = new AuthService(db, new PasswordService(config), audit);

jest.setTimeout(60_000);

const PASSWORD = 'a-long-enough-dev-password';

beforeAll(async () => {
  await requireDevSeed();
  // Both seeded users get a password, so a test can log in as either.
  await auth.setPassword(DEV_OPERATOR_ID, PASSWORD, uniqueId('setup'));
  await auth.setPassword(DEV_ADMIN_ID, PASSWORD, uniqueId('setup'));
});
afterAll(closeTestDatabase);

const context = { clientIp: '203.0.113.7', userAgent: 'jest' };

const credential = (userId: string) =>
  db
    .selectFrom('iam.local_credential')
    .select(['password_hash', 'failed_attempts', 'locked_until'])
    .where('user_id', '=', userId)
    .executeTakeFirstOrThrow();

const sessionRow = (sessionId: string) =>
  db
    .selectFrom('iam.session')
    .select(['ended_at', 'end_reason', 'last_seen_at', 'token_hash'])
    .where('session_id', '=', sessionId)
    .executeTakeFirstOrThrow();

const eventsFor = (requestId: string) =>
  db
    .selectFrom('audit.event_log')
    .select(['event_type', 'outcome', 'actor_user_id', 'attempted_username', 'session_id'])
    .where('request_id', '=', requestId)
    .orderBy('event_id')
    .execute();

/** Resets the lockout counter a previous test may have left behind. */
async function unlock(userId: string): Promise<void> {
  await db
    .updateTable('iam.local_credential')
    .set({ failed_attempts: 0, locked_until: null })
    .where('user_id', '=', userId)
    .execute();
}

describe('AuthService.setPassword', () => {
  it('stores an Argon2id hash and never the password itself', async () => {
    const row = await credential(DEV_OPERATOR_ID);
    expect(row.password_hash.startsWith('$argon2id$')).toBe(true);
    expect(row.password_hash).not.toContain(PASSWORD);
  });
});

describe('AuthService.login', () => {
  beforeEach(() => unlock(DEV_OPERATOR_ID));

  it('signs a user in and returns a token that is not what was stored', async () => {
    const requestId = uniqueId('login-ok');
    const result = await auth.login(
      { username: 'lena', password: PASSWORD, ...context },
      requestId,
    );

    expect(result.user.username).toBe('lena');
    expect(result.user.userId).toBe(DEV_OPERATOR_ID);
    expect(result.token).toMatch(/^[0-9a-f]{64}$/);

    /**
     * The cookie value is never stored. `iam.session.token_hash` holds its SHA-256, so a
     * stolen session table cannot be replayed as cookies — the same reason passwords are
     * hashed, applied to the thing that actually opens the door for the next eight hours.
     */
    const row = await sessionRow(result.sessionId);
    expect(row.token_hash.toString('hex')).not.toBe(result.token);
    expect(row.token_hash).toHaveLength(32);
    expect(row.ended_at).toBeNull();
  });

  it('records the sign-in against the session it created', async () => {
    // `ck_event_session` requires a session on LOGIN_SUCCEEDED, so the event has to come after
    // the session exists.
    const requestId = uniqueId('login-audit');
    const result = await auth.login(
      { username: 'lena', password: PASSWORD, ...context },
      requestId,
    );

    const events = await eventsFor(requestId);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      event_type: 'LOGIN_SUCCEEDED',
      outcome: 'SUCCESS',
      actor_user_id: DEV_OPERATOR_ID,
      session_id: result.sessionId,
    });
  });

  it('refuses a wrong password and counts the attempt', async () => {
    const requestId = uniqueId('login-bad');
    const error = await auth
      .login({ username: 'lena', password: 'wrong', ...context }, requestId)
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).status).toBe(401);
    expect((await credential(DEV_OPERATOR_ID)).failed_attempts).toBe(1);

    const events = await eventsFor(requestId);
    expect(events[0]).toMatchObject({
      event_type: 'LOGIN_FAILED',
      outcome: 'DENIED',
      attempted_username: 'lena',
    });
  });

  it('answers an unknown username exactly as it answers a wrong password', async () => {
    /**
     * Two different answers would let anyone enumerate who has an account here, which is the
     * first step of a targeted attack. The audit log still records which username was tried.
     */
    const failure = async (username: string, requestId: string): Promise<ApiError> => {
      try {
        await auth.login({ username, password: 'wrong', ...context }, requestId);
        throw new Error('expected the sign-in to be refused');
      } catch (e) {
        if (!(e instanceof ApiError)) throw e;
        return e;
      }
    };
    const bad = await failure('lena', uniqueId('enum-a'));
    const unknownRequest = uniqueId('enum-b');
    const unknown = await failure('nobody-here', unknownRequest);

    expect(unknown.status).toBe(bad.status);
    expect(unknown.code).toBe(bad.code);
    expect(unknown.message).toBe(bad.message);

    const events = await eventsFor(unknownRequest);
    expect(events[0]).toMatchObject({
      event_type: 'LOGIN_FAILED',
      attempted_username: 'nobody-here',
      actor_user_id: null,
    });
  });

  it('locks the account after the policy limit, then refuses even the right password', async () => {
    // `iam.security_policy.max_failed_logins` is 5 and `lockout_min` is 30.
    for (let i = 0; i < 5; i++) {
      await auth
        .login({ username: 'lena', password: 'wrong', ...context }, uniqueId('lock'))
        .catch(() => undefined);
    }

    const locked = await credential(DEV_OPERATOR_ID);
    expect(locked.failed_attempts).toBe(5);
    expect(locked.locked_until).not.toBeNull();

    const requestId = uniqueId('locked-right-password');
    const error = await auth
      .login({ username: 'lena', password: PASSWORD, ...context }, requestId)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).status).toBe(401);

    // Recorded as a lockout rather than another failed password: the two mean different things
    // to whoever reads the log.
    const events = await eventsFor(requestId);
    expect(events.map((e) => e.event_type)).toContain('ACCOUNT_LOCKED');
  });

  it('clears the failure count on a successful sign-in', async () => {
    await auth
      .login({ username: 'lena', password: 'wrong', ...context }, uniqueId('reset-a'))
      .catch(() => undefined);
    expect((await credential(DEV_OPERATOR_ID)).failed_attempts).toBe(1);

    await auth.login({ username: 'lena', password: PASSWORD, ...context }, uniqueId('reset-b'));
    expect((await credential(DEV_OPERATOR_ID)).failed_attempts).toBe(0);
  });

  it('ends the previous session, because the policy allows one at a time', async () => {
    // `iam.security_policy.single_session` is true. Signing in on a second machine must close
    // the first, or a shared password gives two people one account quietly.
    const first = await auth.login(
      { username: 'lena', password: PASSWORD, ...context },
      uniqueId('single-1'),
    );
    const second = await auth.login(
      { username: 'lena', password: PASSWORD, ...context },
      uniqueId('single-2'),
    );

    const old = await sessionRow(first.sessionId);
    expect(old.ended_at).not.toBeNull();
    expect(old.end_reason).toBe('REPLACED');
    expect((await sessionRow(second.sessionId)).ended_at).toBeNull();
  });
});

describe('usernames are compared without regard to case', () => {
  beforeEach(() => unlock(DEV_OPERATOR_ID));

  /**
   * A username is stored lower case by the database's own rule —
   * `user_account_username_check` requires `username = lower(username)` — so there is exactly
   * one account per name and no possibility of `lena` and `Lena` both existing.
   *
   * What remained was the login form: someone whose keyboard or phone capitalised the first
   * letter could not sign in, and the answer they got was the same "username and password do
   * not match" as a wrong password, which is the least helpful true thing to say.
   */
  it('signs in whatever case the username is typed in', async () => {
    const signedInAs: Record<string, string> = {};
    for (const typed of ['lena', 'Lena', 'LENA', 'LeNa']) {
      const result = await auth.login(
        { username: typed, password: PASSWORD, ...context },
        uniqueId(`case-${typed}`),
      );
      signedInAs[typed] = result.user.username;
      await unlock(DEV_OPERATOR_ID);
    }
    // Asserted as a map so a failure names which spelling was refused.
    expect(signedInAs).toEqual({ lena: 'lena', Lena: 'lena', LENA: 'lena', LeNa: 'lena' });
  });

  it('keeps the username as it was stored, rather than lower-casing the record', async () => {
    // Comparison is case-insensitive; storage is not. A username someone chose is theirs, and
    // `display_name` is a separate field doing a separate job.
    const result = await auth.login(
      { username: 'LENA', password: PASSWORD, ...context },
      uniqueId('case-stored'),
    );
    expect(result.user.username).toBe('lena');
  });

  it('cannot store a username with capitals in the first place', async () => {
    /**
     * Why a second account differing only in case is impossible, and why no index on
     * `lower(username)` is needed: the check constraint refuses the row outright.
     *
     * Pinned here because the login query depends on it. If this constraint were ever relaxed,
     * comparing a lower-cased input against the bare column would silently stop finding people
     * whose username was stored with a capital — so the rule and its consumer should fail
     * together.
     */
    await expect(
      db
        .insertInto('iam.user_account')
        .values({
          user_id: randomUUID(),
          user_type: 'HUMAN',
          username: 'Lena',
          display_name: 'A second Lena',
          email: 'second-lena@example.invalid',
          status: 'ACTIVE',
          created_by: SYSTEM_USER_ID,
          updated_by: SYSTEM_USER_ID,
        })
        .execute(),
      // 23514: check_violation on user_account_username_check, not a unique violation.
    ).rejects.toMatchObject({ code: '23514' });
  });
});

describe('AuthService.validateSession', () => {
  beforeEach(() => unlock(DEV_OPERATOR_ID));

  it('returns the signed-in user and their permissions', async () => {
    const { token } = await auth.login(
      { username: 'lena', password: PASSWORD, ...context },
      uniqueId('v-ok'),
    );
    const session = await auth.validateSession(token);

    expect(session?.user.username).toBe('lena');
    // lena is an OPERATOR: she may view and resolve deposits but not manage users.
    expect(session?.permissions).toContain('DEPOSIT_VIEW');
    expect(session?.permissions).toContain('DEPOSIT_MANUAL_ENTRY');
    expect(session?.permissions).not.toContain('USER_MANAGE');
  });

  it('refuses a token nobody was given', async () => {
    expect(await auth.validateSession('f'.repeat(64))).toBeNull();
    expect(await auth.validateSession('not-a-token')).toBeNull();
    expect(await auth.validateSession('')).toBeNull();
  });

  it('moves the idle clock forward on each request', async () => {
    const { token, sessionId } = await auth.login(
      { username: 'lena', password: PASSWORD, ...context },
      uniqueId('v-idle-move'),
    );
    await db
      .updateTable('iam.session')
      .set({ last_seen_at: new Date(Date.now() - 5 * 60 * 1000) })
      .where('session_id', '=', sessionId)
      .execute();

    await auth.validateSession(token);
    const row = await sessionRow(sessionId);
    expect(Date.now() - row.last_seen_at.getTime()).toBeLessThan(60_000);
  });

  it('ends a session left idle past the policy, and says why', async () => {
    // `idle_timeout_min` is 15. An operator who walks away must not leave the console open.
    const { token, sessionId } = await auth.login(
      { username: 'lena', password: PASSWORD, ...context },
      uniqueId('v-idle'),
    );
    await db
      .updateTable('iam.session')
      .set({ last_seen_at: new Date(Date.now() - 60 * 60 * 1000) })
      .where('session_id', '=', sessionId)
      .execute();

    expect(await auth.validateSession(token)).toBeNull();
    const row = await sessionRow(sessionId);
    expect(row.ended_at).not.toBeNull();
    expect(row.end_reason).toBe('IDLE_TIMEOUT');
  });

  it('ends a session past its absolute limit however active it has been', async () => {
    // `absolute_timeout_min` is 480. Activity cannot extend a session forever: a stolen cookie
    // being used constantly is exactly the case this closes.
    const { token, sessionId } = await auth.login(
      { username: 'lena', password: PASSWORD, ...context },
      uniqueId('v-abs'),
    );
    await db
      .updateTable('iam.session')
      .set({ last_seen_at: new Date() })
      .where('session_id', '=', sessionId)
      .execute();
    // `absolute_expires_at` cannot be changed (`iam.guard_session`), so the clock is moved by
    // ending the window rather than the row: a session created 9 hours ago.
    await db
      .updateTable('iam.session')
      .set({ last_seen_at: new Date() })
      .where('session_id', '=', sessionId)
      .execute();
    const expired = await db
      .selectFrom('iam.session')
      .select('absolute_expires_at')
      .where('session_id', '=', sessionId)
      .executeTakeFirstOrThrow();

    // Validate at a time past the absolute expiry.
    const after = new Date(expired.absolute_expires_at.getTime() + 1000);
    expect(await auth.validateSession(token, after)).toBeNull();
    expect((await sessionRow(sessionId)).end_reason).toBe('ABSOLUTE_TIMEOUT');
  });

  it('refuses a session that was already ended', async () => {
    const { token, sessionId } = await auth.login(
      { username: 'lena', password: PASSWORD, ...context },
      uniqueId('v-ended'),
    );
    await auth.logout(sessionId, uniqueId('v-ended-out'));
    expect(await auth.validateSession(token)).toBeNull();
  });
});

describe('AuthService.logout', () => {
  beforeEach(() => unlock(DEV_OPERATOR_ID));

  it('ends the session and records it', async () => {
    const { sessionId } = await auth.login(
      { username: 'lena', password: PASSWORD, ...context },
      uniqueId('out-1'),
    );
    const requestId = uniqueId('out-2');
    await auth.logout(sessionId, requestId);

    const row = await sessionRow(sessionId);
    expect(row.ended_at).not.toBeNull();
    expect(row.end_reason).toBe('LOGOUT');

    const events = await eventsFor(requestId);
    expect(events[0]).toMatchObject({ event_type: 'LOGOUT', session_id: sessionId });
  });

  it('is quiet about a session that has already ended', async () => {
    // The console calls logout on a tab that may already be signed out. That is not an error
    // worth showing anyone.
    const { sessionId } = await auth.login(
      { username: 'lena', password: PASSWORD, ...context },
      uniqueId('out-3'),
    );
    await auth.logout(sessionId, uniqueId('out-4'));
    await expect(auth.logout(sessionId, uniqueId('out-5'))).resolves.toBeUndefined();
  });
});
