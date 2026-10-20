import { Inject, Injectable } from '@nestjs/common';
import { AuditService } from '../../../common/audit/audit.service';
import type { Database } from '../../../common/db/db';
import { DATABASE } from '../../../common/db/db';
import { ApiError } from '../../../common/db/pg-errors';
import { withTx } from '../../../common/db/with-tx';
import type { Actor } from '../approvals/approvals.service';
import { guardIam } from '../iam-errors';
import type { UpdateSecurityPolicyDto } from './policy.dto';
import type { ApprovalPolicyItem, SecurityPolicyResponse } from './policy-response';

/**
 * Kinds of request whose approval is not built yet: they stay LOG_ONLY. Switching one to dual
 * would make the schema refuse the change with nothing in the console able to ask for it.
 */
const NOT_AVAILABLE = new Set(['DEPOSIT_ASSIGN_CUSTOMER']);

/**
 * Sign-in rules and which changes need a second person.
 *
 * Both are `SECURITY_POLICY_MANAGE` and take effect at once, logged. The ranges are the
 * database's own CHECK constraints (the DTO repeats them only so the answer is a clear 400, not a
 * constraint name); in particular the minimum password length cannot go below 12.
 *
 * Switching a kind of change to dual approval, or back to log only, is a decision about how work
 * is done, so it is made here by an administrator rather than fixed in code. That includes the
 * four user-management kinds (new user, re-enable, grant role, reset login): they were locked to
 * dual approval at first, and unlocked 2026-10-15 at the owner's decision. With them on log only,
 * one administrator can do them alone, so each is still logged under their name.
 */
@Injectable()
export class PolicyService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly audit: AuditService,
  ) {}

  async security(): Promise<SecurityPolicyResponse> {
    const p = await this.db.selectFrom('iam.security_policy').selectAll().executeTakeFirstOrThrow();
    return {
      idleTimeoutMin: p.idle_timeout_min,
      absoluteTimeoutMin: p.absolute_timeout_min,
      singleSession: p.single_session,
      maxFailedLogins: p.max_failed_logins,
      lockoutMin: p.lockout_min,
      passwordMinLength: p.password_min_length,
      approvalExpiryHours: p.approval_expiry_hours,
      closedCustomerRetentionDays: p.closed_customer_retention_days,
      ipAllowlistEnabled: p.ip_allowlist_enabled,
      updatedAt: p.updated_at.toISOString(),
    };
  }

  async updateSecurity(dto: UpdateSecurityPolicyDto, actor: Actor): Promise<void> {
    const set = {
      ...(dto.idleTimeoutMin !== undefined ? { idle_timeout_min: dto.idleTimeoutMin } : {}),
      ...(dto.absoluteTimeoutMin !== undefined
        ? { absolute_timeout_min: dto.absoluteTimeoutMin }
        : {}),
      ...(dto.singleSession !== undefined ? { single_session: dto.singleSession } : {}),
      ...(dto.maxFailedLogins !== undefined ? { max_failed_logins: dto.maxFailedLogins } : {}),
      ...(dto.lockoutMin !== undefined ? { lockout_min: dto.lockoutMin } : {}),
      ...(dto.passwordMinLength !== undefined
        ? { password_min_length: dto.passwordMinLength }
        : {}),
      ...(dto.approvalExpiryHours !== undefined
        ? { approval_expiry_hours: dto.approvalExpiryHours }
        : {}),
      ...(dto.closedCustomerRetentionDays !== undefined
        ? { closed_customer_retention_days: dto.closedCustomerRetentionDays }
        : {}),
    };
    if (Object.keys(set).length === 0) {
      throw new ApiError(400, 'VALIDATION_FAILED', 'This request changes nothing.');
    }
    await guardIam(() =>
      withTx(this.db, async (tx) => {
        const before = await tx
          .selectFrom('iam.security_policy')
          .selectAll()
          .executeTakeFirstOrThrow();
        const after = await tx
          .updateTable('iam.security_policy')
          .set({ ...set, updated_by: actor.userId })
          .where('policy_id', '=', 1)
          .returningAll()
          .executeTakeFirstOrThrow();
        await this.audit.record(tx, {
          actor,
          eventType: 'RECORD_UPDATED',
          objectTable: 'iam.security_policy',
          objectId: '1',
          before: pick(before, Object.keys(set)),
          after: pick(after, Object.keys(set)),
        });
      }),
    );
  }

  async approvals(): Promise<ApprovalPolicyItem[]> {
    const rows = await this.db
      .selectFrom('iam.approval_policy as p')
      .innerJoin('iam.dict_request_type as t', 't.code', 'p.request_type')
      .select(['p.request_type', 'p.mode', 'p.updated_at', 't.name', 't.description'])
      .orderBy('t.sort_order')
      .execute();
    return rows.map((r) => ({
      requestType: r.request_type,
      name: r.name,
      description: r.description,
      mode: r.mode as 'LOG_ONLY' | 'DUAL_APPROVAL',
      locked: NOT_AVAILABLE.has(r.request_type),
      updatedAt: r.updated_at.toISOString(),
    }));
  }

  async setApprovalMode(
    requestType: string,
    mode: 'LOG_ONLY' | 'DUAL_APPROVAL',
    actor: Actor,
  ): Promise<void> {
    if (NOT_AVAILABLE.has(requestType) && mode === 'DUAL_APPROVAL') {
      throw new ApiError(
        422,
        'NOT_AVAILABLE_YET',
        'Approval for this kind of change is not built yet, so it stays "log only".',
      );
    }
    await guardIam(() =>
      withTx(this.db, async (tx) => {
        const before = await tx
          .selectFrom('iam.approval_policy')
          .select('mode')
          .where('request_type', '=', requestType)
          .executeTakeFirst();
        if (!before) throw new ApiError(404, 'REQUEST_TYPE_NOT_FOUND', 'No such request type.');
        if (before.mode === mode) return;
        // The schema requires exactly this event, by this actor, for this setting, in this
        // transaction (`iam.require_policy_event`).
        await this.audit.record(tx, {
          actor,
          eventType: 'MAKER_CHECKER_SETTING_CHANGED',
          objectTable: 'iam.approval_policy',
          objectId: requestType,
          before: { mode: before.mode },
          after: { mode },
        });
        await tx
          .updateTable('iam.approval_policy')
          .set({ mode, updated_by: actor.userId })
          .where('request_type', '=', requestType)
          .execute();
      }),
    );
  }
}

const COLUMN: Record<string, string> = {
  idle_timeout_min: 'idle_timeout_min',
  absolute_timeout_min: 'absolute_timeout_min',
  single_session: 'single_session',
  max_failed_logins: 'max_failed_logins',
  lockout_min: 'lockout_min',
  password_min_length: 'password_min_length',
  approval_expiry_hours: 'approval_expiry_hours',
  closed_customer_retention_days: 'closed_customer_retention_days',
};

/** The named columns of a policy row: what the audit event says changed. */
function pick(row: object, keys: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of keys) {
    const column = COLUMN[k];
    if (column) out[column] = (row as Record<string, unknown>)[column];
  }
  return out;
}
