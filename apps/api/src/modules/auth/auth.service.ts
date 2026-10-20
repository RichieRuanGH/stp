import { describePasswordProblems, passwordProblems } from '@stp/shared';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { AuditService } from '../../common/audit/audit.service';
import type { Database } from '../../common/db/db';
import { DATABASE } from '../../common/db/db';
import { ApiError } from '../../common/db/pg-errors';
import { withTx } from '../../common/db/with-tx';
import { PasswordService } from './password.service';

export interface SessionUser {
  readonly userId: string;
  readonly username: string;
  readonly displayName: string;
}

export interface ActiveSession {
  readonly sessionId: string;
  readonly user: SessionUser;
  /** `iam.permission.permission_code` for every role the user holds. */
  readonly permissions: readonly string[];
  /** `iam.role.role_code` of every role the user holds, e.g. `ADMIN`. For display and the menu. */
  readonly roles: readonly string[];
  /**
   * True while the user is on a password somebody else chose (a new account, or a reset). Until
   * they change it, the only things they can do are change it and sign out.
   */
  readonly mustChangePassword: boolean;
}

export interface LoginInput {
  readonly username: string;
  readonly password: string;
  readonly clientIp: string;
  readonly userAgent?: string | undefined;
}

export interface LoginResult {
  readonly sessionId: string;
  /** The cookie value. Returned once and never stored; only its SHA-256 is kept. */
  readonly token: string;
  readonly user: SessionUser;
  readonly permissions: readonly string[];
  readonly roles: readonly string[];
  readonly mustChangePassword: boolean;
}

/**
 * One answer for every failed sign-in.
 *
 * Wrong password, unknown username, locked account and disabled user all produce this. Any
 * difference between them lets someone enumerate who has an account here, which is the first
 * step of a targeted attack. The audit log keeps the distinction; the caller does not get it.
 */
const SIGN_IN_FAILED = () =>
  new ApiError(401, 'SIGN_IN_FAILED', 'That username and password do not match.');

/** SHA-256 of the cookie value: exactly the 32 bytes `iam.session.token_hash` requires. */
const hashToken = (token: string): Buffer => createHash('sha256').update(token, 'utf8').digest();

@Injectable()
export class AuthService {
  private readonly log = new Logger(AuthService.name);

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly passwords: PasswordService,
    private readonly audit: AuditService,
  ) {}

  /**
   * Sets a user's password.
   *
   * `trg_audit_local_credential` is deferred and refuses the transaction without an audit event
   * naming `iam.local_credential`, and `iam.require_credential_approval` lets this through only
   * while `iam.bootstrap_open()` holds or when the user is changing their own password. The
   * event is therefore `PASSWORD_CHANGED` by the user themselves, which satisfies both and is
   * what a self-service change will look like when that page exists.
   */
  async setPassword(userId: string, password: string, requestId: string): Promise<void> {
    const hash = await this.passwords.hash(password);
    await withTx(this.db, async (tx) => {
      await tx
        .insertInto('iam.local_credential')
        .values({
          user_id: userId,
          user_type: 'HUMAN',
          password_hash: hash,
          // One pepper so far. A rotation bumps this and re-hashes on next sign-in.
          pepper_version: 1,
          must_change_password: false,
        })
        .onConflict((oc) =>
          oc.column('user_id').doUpdateSet({
            password_hash: hash,
            pepper_version: 1,
            password_changed_at: new Date(),
            failed_attempts: 0,
            locked_until: null,
          }),
        )
        .execute();

      await this.audit.record(tx, {
        actor: { userId, requestId },
        eventType: 'PASSWORD_CHANGED',
        objectTable: 'iam.local_credential',
        objectId: userId,
      });
    });
  }

  async login(input: LoginInput, requestId: string): Promise<LoginResult> {
    const policy = await this.policy();

    const account = await this.db
      .selectFrom('iam.user_account as u')
      .leftJoin('iam.local_credential as c', 'c.user_id', 'u.user_id')
      .select([
        'u.user_id',
        'u.username',
        'u.display_name',
        'u.status',
        'c.password_hash',
        'c.failed_attempts',
        'c.locked_until',
        'c.must_change_password',
      ])
      /**
       * The typed username is lower-cased; the stored column is compared as it is.
       *
       * That asymmetry is deliberate and it rests on a constraint that already exists:
       * `user_account_username_check` requires `username = lower(username)` (a short login name
       * or an email address), so a stored username is lower case by the database's own rule. There is nothing to normalise on
       * that side, and `lower(u.username) = …` would only make the plain unique index
       * `uq_user_username` unusable — an expression over a column cannot use an index on the
       * bare column, and nothing warns when a query quietly turns into a scan.
       *
       * Lower-cased in SQL rather than in TypeScript so there is one definition of it, in the
       * same place as the rule it has to agree with.
       */
      .where('u.username', '=', sql<string>`lower(${input.username})`)
      .where('u.user_type', '=', 'HUMAN')
      .executeTakeFirst();

    /**
     * The password is verified even when there is no account, against a throwaway hash.
     * Returning early would make an unknown username measurably faster than a wrong password,
     * and that timing difference is the same account enumeration the shared message prevents.
     */
    if (!account?.password_hash) {
      await this.passwords.verify('$argon2id$v=19$m=65536,t=3,p=4$invalid$invalid', input.password);
      await this.recordFailure(requestId, null, input, 'LOGIN_FAILED');
      throw SIGN_IN_FAILED();
    }

    if (account.locked_until && account.locked_until > new Date()) {
      await this.recordFailure(requestId, account.user_id, input, 'ACCOUNT_LOCKED');
      throw SIGN_IN_FAILED();
    }

    if (account.status !== 'ACTIVE') {
      await this.recordFailure(requestId, account.user_id, input, 'LOGIN_FAILED');
      throw SIGN_IN_FAILED();
    }

    if (!(await this.passwords.verify(account.password_hash, input.password))) {
      const attempts = (account.failed_attempts ?? 0) + 1;
      const locked = attempts >= policy.maxFailedLogins;
      await this.db
        .updateTable('iam.local_credential')
        .set({
          failed_attempts: attempts,
          locked_until: locked ? new Date(Date.now() + policy.lockoutMinutes * 60 * 1000) : null,
        })
        .where('user_id', '=', account.user_id)
        .execute();

      await this.recordFailure(requestId, account.user_id, input, 'LOGIN_FAILED');
      if (locked) {
        await this.recordFailure(requestId, account.user_id, input, 'ACCOUNT_LOCKED');
        this.log.warn({ requestId, userId: account.user_id }, 'account locked after failures');
      }
      throw SIGN_IN_FAILED();
    }

    const token = randomBytes(32).toString('hex');
    const sessionId = randomUUID();
    const now = new Date();

    await withTx(this.db, async (tx) => {
      await tx
        .updateTable('iam.local_credential')
        .set({ failed_attempts: 0, locked_until: null })
        .where('user_id', '=', account.user_id)
        .execute();

      if (policy.singleSession) {
        // `iam.security_policy.single_session`: signing in on a second machine closes the
        // first. Without it a shared password quietly gives two people one account.
        await tx
          .updateTable('iam.session')
          .set({ ended_at: now, end_reason: 'REPLACED' })
          .where('user_id', '=', account.user_id)
          .where('ended_at', 'is', null)
          .execute();
      }

      await tx
        .insertInto('iam.session')
        .values({
          session_id: sessionId,
          token_hash: hashToken(token),
          user_id: account.user_id,
          user_type: 'HUMAN',
          auth_method: 'LOCAL',
          client_ip: input.clientIp,
          user_agent: input.userAgent ?? null,
          created_at: now,
          last_seen_at: now,
          absolute_expires_at: new Date(now.getTime() + policy.absoluteTimeoutMin * 60 * 1000),
        })
        .execute();

      // `ck_event_session` requires a session on LOGIN_SUCCEEDED, so this comes after it.
      await this.audit.record(tx, {
        actor: {
          userId: account.user_id,
          requestId,
          sessionId,
          clientIp: input.clientIp,
          userAgent: input.userAgent ?? null,
        },
        eventType: 'LOGIN_SUCCEEDED',
      });
    });

    const user: SessionUser = {
      userId: account.user_id,
      username: account.username,
      displayName: account.display_name,
    };
    return {
      sessionId,
      token,
      user,
      permissions: await this.permissionsOf(account.user_id),
      roles: await this.rolesOf(account.user_id),
      mustChangePassword: account.must_change_password ?? false,
    };
  }

  /**
   * Returns the session behind a cookie value, or null.
   *
   * Null for every reason: no such token, ended, idle too long, past its absolute limit, user
   * no longer active. The caller turns that into one 401, because the difference matters to the
   * audit log and not to whoever is holding the cookie.
   *
   * `now` is a parameter so the timeout branches can be tested without waiting hours.
   */
  async validateSession(token: string, now: Date = new Date()): Promise<ActiveSession | null> {
    if (!/^[0-9a-f]{64}$/.test(token)) return null;

    const policy = await this.policy();
    const row = await this.db
      .selectFrom('iam.session as s')
      .innerJoin('iam.user_account as u', 'u.user_id', 's.user_id')
      .leftJoin('iam.local_credential as c', 'c.user_id', 'u.user_id')
      .select([
        'c.must_change_password',
        's.session_id',
        's.user_id',
        's.last_seen_at',
        's.absolute_expires_at',
        's.ended_at',
        'u.username',
        'u.display_name',
        'u.status',
      ])
      .where('s.token_hash', '=', hashToken(token))
      .executeTakeFirst();

    if (!row || row.ended_at) return null;

    if (row.absolute_expires_at <= now) return this.endSession(row.session_id, 'ABSOLUTE_TIMEOUT');
    const idleDeadline = new Date(row.last_seen_at.getTime() + policy.idleTimeoutMin * 60 * 1000);
    if (idleDeadline <= now) return this.endSession(row.session_id, 'IDLE_TIMEOUT');
    if (row.status !== 'ACTIVE') return this.endSession(row.session_id, 'USER_DISABLED');

    // The idle clock restarts on every request, which is what "idle" means.
    await this.db
      .updateTable('iam.session')
      .set({ last_seen_at: now })
      .where('session_id', '=', row.session_id)
      .execute();

    return {
      sessionId: row.session_id,
      user: { userId: row.user_id, username: row.username, displayName: row.display_name },
      permissions: await this.permissionsOf(row.user_id),
      roles: await this.rolesOf(row.user_id),
      mustChangePassword: row.must_change_password ?? false,
    };
  }

  /**
   * The signed-in user changes their own password.
   *
   * The current one is asked for again: a session left open must not be enough to take over the
   * account. The new one has to meet `iam.security_policy.password_min_length`, and differ from
   * the current. Clears `must_change_password`, which is what lets someone on a temporary
   * password into the rest of the console.
   *
   * The audit event comes BEFORE the update, and that is required, not tidy:
   * `iam.require_credential_approval` lets a self-service change through only when a
   * `PASSWORD_CHANGED` event by that user already exists in the same transaction.
   */
  async changePassword(
    session: ActiveSession,
    input: { currentPassword: string; newPassword: string },
    requestId: string,
  ): Promise<void> {
    const cred = await this.db
      .selectFrom('iam.local_credential')
      .select('password_hash')
      .where('user_id', '=', session.user.userId)
      .executeTakeFirst();
    if (!cred || !(await this.passwords.verify(cred.password_hash, input.currentPassword))) {
      throw new ApiError(400, 'CURRENT_PASSWORD_WRONG', 'The current password is not right.');
    }
    const { password_min_length: minLength } = await this.db
      .selectFrom('iam.security_policy')
      .select('password_min_length')
      .executeTakeFirstOrThrow();
    const problems = passwordProblems(input.newPassword, minLength);
    if (problems.length > 0) {
      throw new ApiError(
        400,
        'PASSWORD_TOO_WEAK',
        `The new password needs: ${describePasswordProblems(problems, minLength)}.`,
      );
    }
    if (input.newPassword === input.currentPassword) {
      throw new ApiError(
        400,
        'PASSWORD_UNCHANGED',
        'Choose a password different from the current one.',
      );
    }
    const hash = await this.passwords.hash(input.newPassword);

    await withTx(this.db, async (tx) => {
      await this.audit.record(tx, {
        actor: { userId: session.user.userId, requestId, sessionId: session.sessionId },
        eventType: 'PASSWORD_CHANGED',
        objectTable: 'iam.local_credential',
        objectId: session.user.userId,
      });
      await tx
        .updateTable('iam.local_credential')
        .set({
          password_hash: hash,
          pepper_version: 1,
          must_change_password: false,
          password_changed_at: new Date(),
        })
        .where('user_id', '=', session.user.userId)
        .execute();
    });
  }

  /** Ends a session. Quiet when it has already ended: a second tab logging out is not an error. */
  async logout(sessionId: string, requestId: string): Promise<void> {
    await withTx(this.db, async (tx) => {
      const row = await tx
        .updateTable('iam.session')
        .set({ ended_at: new Date(), end_reason: 'LOGOUT' })
        .where('session_id', '=', sessionId)
        .where('ended_at', 'is', null)
        .returning(['session_id', 'user_id'])
        .executeTakeFirst();
      if (!row) return;

      await this.audit.record(tx, {
        actor: { userId: row.user_id, requestId, sessionId },
        eventType: 'LOGOUT',
      });
    });
  }

  private async endSession(
    sessionId: string,
    reason: 'IDLE_TIMEOUT' | 'ABSOLUTE_TIMEOUT' | 'USER_DISABLED',
  ): Promise<null> {
    await this.db
      .updateTable('iam.session')
      .set({ ended_at: new Date(), end_reason: reason })
      .where('session_id', '=', sessionId)
      .where('ended_at', 'is', null)
      .execute();
    return null;
  }

  /**
   * Records a refused sign-in.
   *
   * Its own transaction, so it survives the error thrown immediately afterwards. A failed login
   * that leaves no trace because the request failed is the one case where the audit log would
   * be most wanted and least present.
   */
  private async recordFailure(
    requestId: string,
    userId: string | null,
    input: LoginInput,
    eventType: 'LOGIN_FAILED' | 'ACCOUNT_LOCKED',
  ): Promise<void> {
    await withTx(this.db, (tx) =>
      this.audit.record(tx, {
        actor: {
          userId,
          requestId,
          attemptedUsername: input.username,
          clientIp: input.clientIp,
          userAgent: input.userAgent ?? null,
        },
        eventType,
        outcome: 'DENIED',
      }),
    );
  }

  private async rolesOf(userId: string): Promise<readonly string[]> {
    const rows = await this.db
      .selectFrom('iam.user_role as ur')
      .innerJoin('iam.role as r', 'r.role_id', 'ur.role_id')
      .select('r.role_code')
      .where('ur.user_id', '=', userId)
      .orderBy('r.role_code')
      .execute();
    return rows.map((r) => r.role_code);
  }

  private async permissionsOf(userId: string): Promise<readonly string[]> {
    const rows = await this.db
      .selectFrom('iam.user_role as ur')
      .innerJoin('iam.role_permission as rp', 'rp.role_id', 'ur.role_id')
      .select('rp.permission_code')
      .where('ur.user_id', '=', userId)
      .distinct()
      .execute();
    return rows.map((r) => r.permission_code);
  }

  /** `iam.security_policy` is a single row by construction (`chain_head`-style `policy_id = 1`). */
  private async policy(): Promise<{
    idleTimeoutMin: number;
    absoluteTimeoutMin: number;
    singleSession: boolean;
    maxFailedLogins: number;
    lockoutMinutes: number;
  }> {
    const row = await this.db
      .selectFrom('iam.security_policy')
      .select([
        'idle_timeout_min',
        'absolute_timeout_min',
        'single_session',
        'max_failed_logins',
        'lockout_min',
      ])
      .executeTakeFirstOrThrow();
    return {
      idleTimeoutMin: row.idle_timeout_min,
      absoluteTimeoutMin: row.absolute_timeout_min,
      singleSession: row.single_session,
      maxFailedLogins: row.max_failed_logins,
      lockoutMinutes: row.lockout_min,
    };
  }
}
