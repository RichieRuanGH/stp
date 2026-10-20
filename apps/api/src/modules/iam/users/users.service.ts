import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { uuidv7 } from 'uuidv7';
import { AuditService } from '../../../common/audit/audit.service';
import type { Database, Queryable } from '../../../common/db/db';
import { DATABASE } from '../../../common/db/db';
import { ApiError } from '../../../common/db/pg-errors';
import { withTx } from '../../../common/db/with-tx';
import { escapeLike } from '../../deposits/escape-like';
import { ApprovalsService, type Actor } from '../approvals/approvals.service';
import { UserChanges } from './user-changes';
import { guardIam } from '../iam-errors';
import type { CreateUserDto, UpdateUserDto } from './user.dto';
import type { UserResponse } from './user-response';

/**
 * What a change to a user came to: made now, or only asked for (a second person has to approve
 * it, and nothing has changed yet). A one-time password, when there is one, is here and nowhere
 * else, and only this once.
 */
export type UserChange =
  | { readonly applied: false; readonly requestId: string }
  | {
      readonly applied: true;
      readonly userId: string;
      readonly username?: string;
      readonly role?: string;
      readonly temporaryPassword?: string;
    };

const reasonRequired = (reason: string | undefined): string => {
  const text = reason?.trim();
  if (!text) {
    throw new ApiError(
      400,
      'REASON_REQUIRED',
      'This change needs a second person to approve it, and a reason for them to read.',
    );
  }
  return text;
};

export interface UserFilter {
  readonly search?: string | undefined;
  readonly status?: string | undefined;
  readonly limit: number;
  readonly offset: number;
}

/**
 * The people who use the console.
 *
 * Which changes wait for a second administrator is the schema's rule, not this service's:
 * creating a user, bringing one back, granting a role and resetting a login each open a request
 * (`iam.approval_policy` seeds all four DUAL_APPROVAL); disabling a user, taking a role away,
 * ending sessions and editing a name take effect at once and are logged. Nobody can act on their
 * own account in a way that could lock them out, and the database keeps at least two active
 * administrators whatever is attempted here.
 */
@Injectable()
export class UsersService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly audit: AuditService,
    private readonly approvals: ApprovalsService,
    private readonly changes: UserChanges,
  ) {}

  async list(filter: UserFilter): Promise<{ rows: UserResponse[]; total: number }> {
    const base = () => {
      let q = this.db.selectFrom('iam.user_account as u').where('u.user_type', '=', 'HUMAN');
      if (filter.status) q = q.where('u.status', '=', filter.status);
      if (filter.search?.trim()) {
        const term = `%${escapeLike(filter.search.trim())}%`;
        q = q.where((eb) =>
          eb.or([
            eb('u.username', 'ilike', term),
            eb('u.display_name', 'ilike', term),
            eb('u.email', 'ilike', term),
          ]),
        );
      }
      return q;
    };

    const users = await base()
      .leftJoin('iam.local_credential as c', 'c.user_id', 'u.user_id')
      .select([
        'u.user_id',
        'u.username',
        'u.display_name',
        'u.email',
        'u.status',
        'u.created_at',
        'c.must_change_password',
        (eb) =>
          eb
            .selectFrom('iam.session as s')
            .select((e) => e.fn.max('s.created_at').as('last'))
            .whereRef('s.user_id', '=', 'u.user_id')
            .as('last_sign_in'),
        (eb) =>
          eb
            .selectFrom('iam.approval_request as r')
            .select((e) => e.fn.countAll<string>().as('n'))
            .whereRef('r.target_user_id', '=', 'u.user_id')
            .where('r.status', '=', 'PENDING')
            .as('pending'),
      ])
      .orderBy('u.username')
      .limit(filter.limit)
      .offset(filter.offset)
      .execute();

    const ids = users.map((u) => u.user_id);
    const roles =
      ids.length === 0
        ? []
        : await this.db
            .selectFrom('iam.user_role as ur')
            .innerJoin('iam.role as r', 'r.role_id', 'ur.role_id')
            .select(['ur.user_id', 'r.role_id', 'r.role_code', 'r.name'])
            .where('ur.user_id', 'in', ids)
            .orderBy('r.role_code')
            .execute();

    const counted = await base()
      .select((eb) => eb.fn.countAll<string>().as('n'))
      .executeTakeFirstOrThrow();

    return {
      rows: users.map((u) => ({
        userId: u.user_id,
        username: u.username,
        displayName: u.display_name,
        email: u.email,
        status: u.status as 'ACTIVE' | 'DISABLED',
        roles: roles
          .filter((r) => r.user_id === u.user_id)
          .map((r) => ({ roleId: r.role_id, code: r.role_code, name: r.name })),
        mustChangePassword: u.must_change_password ?? false,
        lastSignIn: u.last_sign_in ? new Date(u.last_sign_in).toISOString() : null,
        pendingRequests: Number(u.pending ?? 0),
        createdAt: u.created_at.toISOString(),
      })),
      total: Number(counted.n),
    };
  }

  /**
   * Creates a user — or, when `USER_CREATE` needs a second person, opens a request and creates
   * nothing yet.
   */
  async create(dto: CreateUserDto, actor: Actor): Promise<UserChange> {
    // The email IS the username, in lower case (the DTO lower-cases it), so one comparison covers
    // "Bob@x.com" and "bob@x.com" alike.
    const taken = await this.db
      .selectFrom('iam.user_account')
      .select('user_id')
      .where((eb) => eb.or([eb('username', '=', dto.email), eb('email', '=', dto.email)]))
      .executeTakeFirst();
    if (taken) {
      throw new ApiError(409, 'DUPLICATE_USERNAME', 'A user with that email already exists.');
    }
    const user = {
      user_id: uuidv7(),
      username: dto.email,
      display_name: dto.displayName,
      email: dto.email,
    };

    if (await this.approvals.isRequired('USER_CREATE')) {
      const waiting = await sql<{ n: string }>`
        select count(*)::text as n from iam.approval_request
        where request_type = 'USER_CREATE' and status = 'PENDING'
          and proposed_data ->> 'username' = ${dto.email}`.execute(this.db);
      if (Number(waiting.rows[0]?.n ?? 0) > 0) {
        throw new ApiError(
          409,
          'REQUEST_ALREADY_PENDING',
          'A request to create a user with that email is already waiting for approval.',
        );
      }
      const requestId = await this.approvals.submitNow(actor, {
        type: 'USER_CREATE',
        reason: reasonRequired(dto.reason),
        // Only columns of iam.user_account: the schema compares each key with the row it creates.
        proposed: { ...user, user_type: 'HUMAN', status: 'ACTIVE' },
      });
      return { applied: false, requestId };
    }

    const made = await guardIam(() =>
      withTx(this.db, (tx) => this.changes.applyCreate(tx, user, actor.userId, actor)),
    );
    return { applied: true, ...made };
  }

  async update(userId: string, dto: UpdateUserDto, actor: Actor): Promise<void> {
    if (dto.displayName === undefined) {
      throw new ApiError(400, 'VALIDATION_FAILED', 'This request changes nothing.');
    }
    await guardIam(() =>
      withTx(this.db, async (tx) => {
        const before = await this.human(tx, userId);
        const after = await tx
          .updateTable('iam.user_account')
          .set({ display_name: dto.displayName, updated_by: actor.userId })
          .where('user_id', '=', userId)
          .returning(['display_name', 'email'])
          .executeTakeFirstOrThrow();
        await this.audit.record(tx, {
          actor,
          eventType: 'RECORD_UPDATED',
          objectTable: 'iam.user_account',
          objectId: userId,
          before: { display_name: before.display_name, email: before.email },
          after,
        });
      }),
    );
  }

  /** Takes effect at once: a person who should not have access must lose it now. */
  async disable(userId: string, reason: string | undefined, actor: Actor): Promise<void> {
    if (userId === actor.userId) {
      throw new ApiError(422, 'CANNOT_DISABLE_SELF', 'You cannot disable your own account.');
    }
    await guardIam(() =>
      withTx(this.db, async (tx) => {
        const user = await this.human(tx, userId);
        if (user.status === 'DISABLED') {
          throw new ApiError(409, 'ALREADY_DISABLED', 'That user is already disabled.');
        }
        await tx
          .updateTable('iam.user_account')
          .set({ status: 'DISABLED', updated_by: actor.userId })
          .where('user_id', '=', userId)
          .execute();
        await this.audit.record(tx, {
          actor,
          eventType: 'RECORD_DISABLED',
          objectTable: 'iam.user_account',
          objectId: userId,
          before: { status: user.status },
          after: { status: 'DISABLED' },
          ...(reason ? { detail: { reason } } : {}),
        });
      }),
    );
  }

  async reactivate(userId: string, reason: string | undefined, actor: Actor): Promise<UserChange> {
    const user = await this.human(this.db, userId);
    if (user.status !== 'DISABLED') {
      throw new ApiError(409, 'NOT_DISABLED', 'That user is not disabled.');
    }
    if (await this.approvals.isRequired('USER_REACTIVATE')) {
      const requestId = await this.approvals.submitNow(actor, {
        type: 'USER_REACTIVATE',
        reason: reasonRequired(reason),
        targetUserId: userId,
        proposed: { status: 'ACTIVE' },
      });
      return { applied: false, requestId };
    }
    const made = await guardIam(() =>
      withTx(this.db, (tx) => this.changes.applyReactivate(tx, userId, actor)),
    );
    return { applied: true, ...made };
  }

  async grantRole(
    userId: string,
    roleId: string,
    reason: string | undefined,
    actor: Actor,
  ): Promise<UserChange> {
    const user = await this.human(this.db, userId);
    if (user.status !== 'ACTIVE') {
      throw new ApiError(409, 'USER_NOT_ACTIVE', 'Roles can only be granted to an active user.');
    }
    const role = await this.db
      .selectFrom('iam.role')
      .select(['role_id', 'name'])
      .where('role_id', '=', roleId)
      .executeTakeFirst();
    if (!role) throw new ApiError(404, 'ROLE_NOT_FOUND', 'No such role.');
    const held = await this.db
      .selectFrom('iam.user_role')
      .select('user_id')
      .where('user_id', '=', userId)
      .where('role_id', '=', roleId)
      .executeTakeFirst();
    if (held) throw new ApiError(409, 'ROLE_ALREADY_HELD', 'That user already has this role.');
    if (await this.approvals.isRequired('ROLE_GRANT')) {
      const requestId = await this.approvals.submitNow(actor, {
        type: 'ROLE_GRANT',
        reason: reasonRequired(reason),
        targetUserId: userId,
        roleId,
        proposed: { role_id: roleId },
      });
      return { applied: false, requestId };
    }
    const made = await guardIam(() =>
      withTx(this.db, (tx) => this.changes.applyGrantRole(tx, userId, roleId, actor)),
    );
    return { applied: true, ...made };
  }

  /** Taking a role away is immediate; the database keeps at least two active administrators. */
  async revokeRole(userId: string, roleId: string, actor: Actor): Promise<void> {
    if (userId === actor.userId) {
      throw new ApiError(422, 'CANNOT_CHANGE_OWN_ROLES', 'You cannot take a role from yourself.');
    }
    await guardIam(() =>
      withTx(this.db, async (tx) => {
        await this.human(tx, userId);
        const role = await tx
          .selectFrom('iam.role')
          .select(['role_code'])
          .where('role_id', '=', roleId)
          .executeTakeFirst();
        const removed = await tx
          .deleteFrom('iam.user_role')
          .where('user_id', '=', userId)
          .where('role_id', '=', roleId)
          .returning('user_id')
          .executeTakeFirst();
        if (!removed)
          throw new ApiError(404, 'ROLE_NOT_HELD', 'That user does not have this role.');
        await this.audit.record(tx, {
          actor,
          eventType: 'ROLE_REVOKED',
          objectTable: 'iam.user_role',
          objectId: userId,
          before: { user_id: userId, role_code: role?.role_code },
        });
      }),
    );
  }

  async resetCredential(
    userId: string,
    reason: string | undefined,
    actor: Actor,
  ): Promise<UserChange> {
    if (userId === actor.userId) {
      throw new ApiError(
        422,
        'CANNOT_RESET_OWN_LOGIN',
        'You cannot reset your own login here. Change your password instead.',
      );
    }
    await this.human(this.db, userId);
    if (await this.approvals.isRequired('CREDENTIAL_RESET')) {
      const requestId = await this.approvals.submitNow(actor, {
        type: 'CREDENTIAL_RESET',
        reason: reasonRequired(reason),
        targetUserId: userId,
        proposed: { action: 'RESET_PASSWORD' },
      });
      return { applied: false, requestId };
    }
    const made = await guardIam(() =>
      withTx(this.db, (tx) => this.changes.applyResetCredential(tx, userId, actor)),
    );
    return { applied: true, ...made };
  }

  /** Signs the user out everywhere, now. */
  async endSessions(userId: string, actor: Actor): Promise<number> {
    return guardIam(() =>
      withTx(this.db, async (tx) => {
        await this.human(tx, userId);
        const ended = await tx
          .updateTable('iam.session')
          .set({ ended_at: new Date(), end_reason: 'REVOKED', ended_by: actor.userId })
          .where('user_id', '=', userId)
          .where('ended_at', 'is', null)
          .returning('session_id')
          .execute();
        await this.audit.record(tx, {
          actor,
          eventType: 'SESSION_ENDED',
          objectTable: 'iam.session',
          objectId: userId,
          detail: { sessions: ended.length, reason: 'ended by an administrator' },
        });
        return ended.length;
      }),
    );
  }

  /** The user, or a 404: the SYSTEM user is not a person and is not managed here. */
  private async human(q: Queryable, userId: string) {
    const user = await q
      .selectFrom('iam.user_account')
      .select(['user_id', 'username', 'display_name', 'email', 'status'])
      .where('user_id', '=', userId)
      .where('user_type', '=', 'HUMAN')
      .executeTakeFirst();
    if (!user) throw new ApiError(404, 'USER_NOT_FOUND', 'No such user.');
    return user;
  }
}
