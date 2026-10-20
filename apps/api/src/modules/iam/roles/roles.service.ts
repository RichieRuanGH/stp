import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { AuditService } from '../../../common/audit/audit.service';
import type { Database, Queryable, Tx } from '../../../common/db/db';
import { DATABASE } from '../../../common/db/db';
import { ApiError } from '../../../common/db/pg-errors';
import { withTx } from '../../../common/db/with-tx';
import type { Actor } from '../approvals/approvals.service';
import { guardIam } from '../iam-errors';
import type { CreateRoleDto, UpdateRoleDto } from './role.dto';
import type { PermissionResponse, RoleResponse } from './role-response';

/**
 * Roles and what each one may do.
 *
 * Permissions are fixed in the code (one per group of console actions); roles are free — an
 * administrator builds one by ticking permissions, and a person's rights are the union of their
 * roles'. Changing a role takes effect at the next request and is logged, not approved (the
 * design: "role permission edits are logged without approval").
 *
 * Kept by the schema, not by this service: a built-in role cannot be deleted, and the built-in
 * ADMIN role cannot lose a permission. The service adds the one that is not a trigger: built-in
 * roles are not renamed.
 */
@Injectable()
export class RolesService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly audit: AuditService,
  ) {}

  async permissions(): Promise<PermissionResponse[]> {
    const rows = await this.db
      .selectFrom('iam.permission')
      .select(['permission_code', 'perm_group', 'name', 'description'])
      .orderBy('sort_order')
      .execute();
    return rows.map((r) => ({
      code: r.permission_code,
      group: r.perm_group,
      name: r.name,
      description: r.description,
    }));
  }

  async list(): Promise<RoleResponse[]> {
    const roles = await this.db
      .selectFrom('iam.role as r')
      .select([
        'r.role_id',
        'r.role_code',
        'r.name',
        'r.description',
        'r.is_builtin',
        (eb) =>
          eb
            .selectFrom('iam.user_role as ur')
            .select((e) => e.fn.countAll<string>().as('n'))
            .whereRef('ur.role_id', '=', 'r.role_id')
            .as('users'),
      ])
      .orderBy('r.is_builtin', 'desc')
      .orderBy('r.role_code')
      .execute();
    const grants = await this.db
      .selectFrom('iam.role_permission')
      .select(['role_id', 'permission_code'])
      .orderBy('permission_code')
      .execute();
    return roles.map((r) => ({
      roleId: r.role_id,
      code: r.role_code,
      name: r.name,
      description: r.description,
      builtin: r.is_builtin,
      permissions: grants.filter((g) => g.role_id === r.role_id).map((g) => g.permission_code),
      users: Number(r.users ?? 0),
    }));
  }

  async create(dto: CreateRoleDto, actor: Actor): Promise<string> {
    await this.assertKnown(this.db, dto.permissions);
    return guardIam(() =>
      withTx(this.db, async (tx) => {
        const roleId = randomUUID();
        await tx
          .insertInto('iam.role')
          .values({
            role_id: roleId,
            role_code: dto.roleCode,
            name: dto.name,
            description: dto.description,
            is_builtin: false,
            created_by: actor.userId,
            updated_by: actor.userId,
          })
          .execute();
        await this.audit.record(tx, {
          actor,
          eventType: 'RECORD_CREATED',
          objectTable: 'iam.role',
          objectId: roleId,
          after: { role_code: dto.roleCode, name: dto.name },
        });
        await this.setPermissions(tx, roleId, [], dto.permissions, actor);
        return roleId;
      }),
    );
  }

  async update(roleId: string, dto: UpdateRoleDto, actor: Actor): Promise<void> {
    if (dto.name === undefined && dto.description === undefined && dto.permissions === undefined) {
      throw new ApiError(400, 'VALIDATION_FAILED', 'This request changes nothing.');
    }
    if (dto.permissions) await this.assertKnown(this.db, dto.permissions);
    await guardIam(() =>
      withTx(this.db, async (tx) => {
        const role = await tx
          .selectFrom('iam.role')
          .select(['role_id', 'role_code', 'name', 'description', 'is_builtin'])
          .where('role_id', '=', roleId)
          .forUpdate()
          .executeTakeFirst();
        if (!role) throw new ApiError(404, 'ROLE_NOT_FOUND', 'No such role.');
        if (role.is_builtin && dto.name !== undefined && dto.name !== role.name) {
          throw new ApiError(422, 'BUILTIN_ROLE', 'A built-in role cannot be renamed.');
        }

        if (dto.name !== undefined || dto.description !== undefined) {
          await tx
            .updateTable('iam.role')
            .set({
              ...(dto.name !== undefined ? { name: dto.name } : {}),
              ...(dto.description !== undefined ? { description: dto.description } : {}),
              updated_by: actor.userId,
            })
            .where('role_id', '=', roleId)
            .execute();
          await this.audit.record(tx, {
            actor,
            eventType: 'RECORD_UPDATED',
            objectTable: 'iam.role',
            objectId: roleId,
            before: { name: role.name, description: role.description },
            after: {
              name: dto.name ?? role.name,
              description: dto.description ?? role.description,
            },
          });
        }

        if (dto.permissions) {
          const held = await tx
            .selectFrom('iam.role_permission')
            .select('permission_code')
            .where('role_id', '=', roleId)
            .execute();
          await this.setPermissions(
            tx,
            roleId,
            held.map((h) => h.permission_code),
            dto.permissions,
            actor,
          );
        }
      }),
    );
  }

  async remove(roleId: string, actor: Actor): Promise<void> {
    await guardIam(() =>
      withTx(this.db, async (tx) => {
        const role = await tx
          .selectFrom('iam.role')
          .select(['role_code', 'is_builtin'])
          .where('role_id', '=', roleId)
          .executeTakeFirst();
        if (!role) throw new ApiError(404, 'ROLE_NOT_FOUND', 'No such role.');
        if (role.is_builtin) {
          throw new ApiError(422, 'BUILTIN_ROLE', 'A built-in role cannot be deleted.');
        }
        const used = await tx
          .selectFrom('iam.user_role')
          .select('user_id')
          .where('role_id', '=', roleId)
          .executeTakeFirst();
        if (used) {
          throw new ApiError(
            409,
            'ROLE_IN_USE',
            'Some users still have this role. Take it from them first.',
          );
        }
        const held = await tx
          .selectFrom('iam.role_permission')
          .select('permission_code')
          .where('role_id', '=', roleId)
          .execute();
        await this.audit.record(tx, {
          actor,
          eventType: 'RECORD_DELETED',
          objectTable: 'iam.role_permission',
          objectId: roleId,
          before: { permissions: held.map((h) => h.permission_code) },
        });
        await this.audit.record(tx, {
          actor,
          eventType: 'RECORD_DELETED',
          objectTable: 'iam.role',
          objectId: roleId,
          before: { role_code: role.role_code },
        });
        await tx.deleteFrom('iam.role').where('role_id', '=', roleId).execute();
      }),
    );
  }

  /** Makes the role's permissions exactly `wanted`, logging what changed. */
  private async setPermissions(
    tx: Tx,
    roleId: string,
    held: readonly string[],
    wanted: readonly string[],
    actor: Actor,
  ): Promise<void> {
    const add = wanted.filter((p) => !held.includes(p));
    const drop = held.filter((p) => !wanted.includes(p));
    if (add.length === 0 && drop.length === 0) return;
    if (drop.length > 0) {
      await tx
        .deleteFrom('iam.role_permission')
        .where('role_id', '=', roleId)
        .where('permission_code', 'in', drop)
        .execute();
    }
    if (add.length > 0) {
      await tx
        .insertInto('iam.role_permission')
        .values(
          add.map((permission_code) => ({
            role_id: roleId,
            permission_code,
            granted_by: actor.userId,
          })),
        )
        .execute();
    }
    await this.audit.record(tx, {
      actor,
      eventType: 'RECORD_UPDATED',
      objectTable: 'iam.role_permission',
      objectId: roleId,
      before: { permissions: [...held].sort() },
      after: { permissions: [...wanted].sort() },
      detail: { added: add, removed: drop },
    });
  }

  private async assertKnown(q: Queryable, codes: readonly string[]): Promise<void> {
    if (codes.length === 0) return;
    const known = await q
      .selectFrom('iam.permission')
      .select('permission_code')
      .where('permission_code', 'in', [...codes])
      .execute();
    const missing = codes.filter((c) => !known.some((k) => k.permission_code === c));
    if (missing.length > 0) {
      throw new ApiError(400, 'UNKNOWN_PERMISSION', `Not a permission: ${missing.join(', ')}.`);
    }
  }
}
