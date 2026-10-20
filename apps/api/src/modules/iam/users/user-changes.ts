import { Injectable } from '@nestjs/common';
import { AuditService } from '../../../common/audit/audit.service';
import type { Tx } from '../../../common/db/db';
import { ApiError } from '../../../common/db/pg-errors';
import { PasswordService } from '../../auth/password.service';
import type { Actor } from '../approvals/approvals.service';
import { generateTempPassword } from '../temp-password';

/** The columns of a new account. Only real columns of `iam.user_account`: see `applyCreate`. */
export interface NewUser {
  readonly user_id: string;
  readonly username: string;
  readonly display_name: string;
  /** Also the username: a user signs in with their email, lower-cased. */
  readonly email: string;
}

/**
 * The four changes to who can use the console, made once, whichever way they are reached.
 *
 * They are made either at once (when `iam.approval_policy` says LOG_ONLY for that kind) or by a
 * second person's approval (DUAL_APPROVAL); the change itself is the same, so it lives here and
 * both paths call it. `makerId` is the person who asked, whose name goes on the row; `actor` is
 * who is acting now (the same person, or the approver, with `approvalRequestId`).
 *
 * Passwords are never in a request. Creating an account or resetting a login generates a one-time
 * password at the moment it happens, stores only its hash, flags it "must change", and returns the
 * plain text ONCE — to the approver, or to the person who made the change when nobody approves.
 */
@Injectable()
export class UserChanges {
  constructor(
    private readonly audit: AuditService,
    private readonly passwords: PasswordService,
  ) {}

  /**
   * Why `NewUser` holds only real columns: when a second person approves, `iam.require_approved`
   * compares every key of the request with the row being inserted and refuses a key the row does
   * not have. Anything else (the roles the person is meant to get) is its own change.
   */
  async applyCreate(
    tx: Tx,
    p: NewUser,
    makerId: string,
    actor: Actor,
    approvalRequestId?: string,
  ): Promise<{ userId: string; username: string; temporaryPassword: string }> {
    const user = await tx
      .insertInto('iam.user_account')
      .values({
        user_id: p.user_id,
        user_type: 'HUMAN',
        username: p.username,
        display_name: p.display_name,
        email: p.email,
        status: 'ACTIVE',
        created_by: makerId,
        updated_by: makerId,
      })
      .returning(['user_id', 'username', 'display_name', 'email', 'status'])
      .executeTakeFirstOrThrow();
    await this.audit.record(tx, {
      actor,
      eventType: 'RECORD_CREATED',
      objectTable: 'iam.user_account',
      objectId: user.user_id,
      ...(approvalRequestId ? { approvalRequestId } : {}),
      after: user,
    });

    const temporaryPassword = generateTempPassword();
    await tx
      .insertInto('iam.local_credential')
      .values({
        user_id: user.user_id,
        user_type: 'HUMAN',
        password_hash: await this.passwords.hash(temporaryPassword),
        pepper_version: 1,
        must_change_password: true,
      })
      .execute();
    await this.audit.record(tx, {
      actor,
      eventType: 'RECORD_CREATED',
      objectTable: 'iam.local_credential',
      objectId: user.user_id,
      ...(approvalRequestId ? { approvalRequestId } : {}),
      // `ck_event_change_data`: a create event must carry what was created. Never the password or
      // its hash — only that a login now exists and has to be changed.
      after: { user_id: user.user_id, login: 'local password', must_change_password: true },
      detail: { note: 'one-time password issued; the user must change it at first sign-in' },
    });
    return { userId: user.user_id, username: user.username, temporaryPassword };
  }

  async applyReactivate(
    tx: Tx,
    targetId: string,
    actor: Actor,
    approvalRequestId?: string,
  ): Promise<{ userId: string; username: string }> {
    const before = await tx
      .selectFrom('iam.user_account')
      .select(['user_id', 'username', 'status'])
      .where('user_id', '=', targetId)
      .where('user_type', '=', 'HUMAN')
      .executeTakeFirst();
    if (!before) throw new ApiError(404, 'USER_NOT_FOUND', 'That user no longer exists.');
    await tx
      .updateTable('iam.user_account')
      .set({ status: 'ACTIVE', updated_by: actor.userId })
      .where('user_id', '=', targetId)
      .execute();
    await this.audit.record(tx, {
      actor,
      eventType: 'RECORD_UPDATED',
      objectTable: 'iam.user_account',
      objectId: targetId,
      ...(approvalRequestId ? { approvalRequestId } : {}),
      before: { status: before.status },
      after: { status: 'ACTIVE' },
    });
    return { userId: targetId, username: before.username };
  }

  async applyGrantRole(
    tx: Tx,
    targetId: string,
    roleId: string,
    actor: Actor,
    approvalRequestId?: string,
  ): Promise<{ userId: string; role: string }> {
    const role = await tx
      .selectFrom('iam.role')
      .select(['role_id', 'role_code'])
      .where('role_id', '=', roleId)
      .executeTakeFirstOrThrow();
    await tx
      .insertInto('iam.user_role')
      .values({
        user_id: targetId,
        user_type: 'HUMAN',
        role_id: role.role_id,
        granted_by: actor.userId,
      })
      .execute();
    await this.audit.record(tx, {
      actor,
      eventType: 'ROLE_GRANTED',
      objectTable: 'iam.user_role',
      objectId: targetId,
      ...(approvalRequestId ? { approvalRequestId } : {}),
      after: { user_id: targetId, role_code: role.role_code },
    });
    return { userId: targetId, role: role.role_code };
  }

  async applyResetCredential(
    tx: Tx,
    targetId: string,
    actor: Actor,
    approvalRequestId?: string,
  ): Promise<{ userId: string; username: string; temporaryPassword: string }> {
    const temporaryPassword = generateTempPassword();
    const hash = await this.passwords.hash(temporaryPassword);
    const exists = await tx
      .selectFrom('iam.local_credential')
      .select('user_id')
      .where('user_id', '=', targetId)
      .executeTakeFirst();
    if (exists) {
      await tx
        .updateTable('iam.local_credential')
        .set({
          password_hash: hash,
          pepper_version: 1,
          must_change_password: true,
          password_changed_at: new Date(),
          failed_attempts: 0,
          locked_until: null,
        })
        .where('user_id', '=', targetId)
        .execute();
    } else {
      await tx
        .insertInto('iam.local_credential')
        .values({
          user_id: targetId,
          user_type: 'HUMAN',
          password_hash: hash,
          pepper_version: 1,
          must_change_password: true,
        })
        .execute();
    }
    await this.audit.record(tx, {
      actor,
      eventType: 'CREDENTIAL_RESET',
      objectTable: 'iam.local_credential',
      objectId: targetId,
      ...(approvalRequestId ? { approvalRequestId } : {}),
      detail: { note: 'one-time password issued; sessions ended' },
    });
    // Whoever held the old password is signed out.
    await tx
      .updateTable('iam.session')
      .set({ ended_at: new Date(), end_reason: 'REVOKED', ended_by: actor.userId })
      .where('user_id', '=', targetId)
      .where('ended_at', 'is', null)
      .execute();
    const user = await tx
      .selectFrom('iam.user_account')
      .select('username')
      .where('user_id', '=', targetId)
      .executeTakeFirstOrThrow();
    return { userId: targetId, username: user.username, temporaryPassword };
  }
}
