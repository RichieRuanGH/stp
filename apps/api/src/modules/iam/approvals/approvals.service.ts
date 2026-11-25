import { Inject, Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { AuditService, type AuditActor } from '../../../common/audit/audit.service';
import type { Database, Tx } from '../../../common/db/db';
import { DATABASE } from '../../../common/db/db';
import { ApiError } from '../../../common/db/pg-errors';
import { withTx } from '../../../common/db/with-tx';
import { guardIam } from '../iam-errors';
import type {
  ApprovalHandler,
  ApprovalRequestRow,
  RequestType,
  SubmitInput,
} from './approval-types';

/** The person acting: their id is always known, unlike a failed login's. */
export type Actor = AuditActor & { readonly userId: string };

/** One row of the queue, with the names a person needs to read it. */
export interface ApprovalListItem {
  readonly row: ApprovalRequestRow;
  readonly typeName: string;
  readonly requestedByName: string;
  readonly decidedByName: string | null;
  /** What the request is about, in a few words: a customer, a user, a role, a deposit. */
  readonly target: string | null;
  /** Whether the person asking may decide it now. */
  readonly canDecide: boolean;
  readonly canCancel: boolean;
}

export interface ApprovalFilter {
  readonly status?: string | undefined;
  readonly type?: string | undefined;
  /** Only requests this user made. */
  readonly mineOnly?: boolean | undefined;
  readonly limit: number;
  readonly offset: number;
}

/** Who is asking: their id and what they may do. */
export interface Viewer {
  readonly userId: string;
  readonly permissions: readonly string[];
}

/**
 * The approval queue: maker-checker for the changes that move money or grant access.
 *
 * A request stores what is proposed and why; a DIFFERENT person with the approve permission makes
 * it real. The service only ever moves a request through PENDING → APPROVED / REJECTED /
 * CANCELLED; what approving DOES is each request type's handler, registered by the module that
 * owns the thing being changed, and it runs in the same transaction as the decision (the schema
 * insists: see `ApprovalHandler`).
 *
 * The database holds the rules and this reports them kindly: a requester cannot decide their own
 * request (`ck_request_four_eyes`), only a pending request can change, proposed values are frozen,
 * and the decider must hold the type's approve permission. The checks here exist so that the
 * operator reads "you cannot approve your own request" and not a trigger's error.
 */
@Injectable()
export class ApprovalsService {
  private readonly log = new Logger(ApprovalsService.name);
  private readonly handlers = new Map<string, ApprovalHandler>();

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly audit: AuditService,
  ) {}

  /** Called by the module that owns a request type, once, at start-up. */
  register(handler: ApprovalHandler): void {
    this.handlers.set(handler.type, handler);
  }

  /**
   * Whether this kind of change currently needs a second person (`iam.approval_policy`).
   * Callers ask before choosing between making the change and submitting it.
   */
  async isRequired(type: RequestType, q: Database | Tx = this.db): Promise<boolean> {
    const row = await q
      .selectFrom('iam.approval_policy')
      .select('mode')
      .where('request_type', '=', type)
      .executeTakeFirst();
    if (!row) throw new Error(`no approval policy for ${type}`);
    return row.mode === 'DUAL_APPROVAL';
  }

  /** Which kinds of change currently need a second person, for forms that ask for a reason. */
  async requirements(): Promise<Record<string, boolean>> {
    const rows = await this.db
      .selectFrom('iam.approval_policy')
      .select(['request_type', 'mode'])
      .execute();
    return Object.fromEntries(rows.map((r) => [r.request_type, r.mode === 'DUAL_APPROVAL']));
  }

  /**
   * Opens a request. Inside the caller's transaction, so the request exists exactly when the
   * rest of what the caller did does.
   */
  async submit(tx: Tx, actor: Actor, input: SubmitInput): Promise<string> {
    const type = await tx
      .selectFrom('iam.dict_request_type')
      .select(['maker_permission', 'name'])
      .where('code', '=', input.type)
      .executeTakeFirstOrThrow();
    const may = await sql<{ ok: boolean }>`
      select iam.has_permission(${actor.userId}::uuid, ${type.maker_permission}) as ok`.execute(tx);
    if (!may.rows[0]?.ok) {
      throw new ApiError(
        403,
        'PERMISSION_DENIED',
        `You do not have permission to request: ${type.name}.`,
      );
    }

    const requestId = randomUUID();
    await tx
      .insertInto('iam.approval_request')
      .values({
        request_id: requestId,
        request_type: input.type,
        status: 'PENDING',
        customer_id: input.customerId ?? null,
        entry_id: input.entryId ?? null,
        txn_id: input.txnId ?? null,
        target_user_id: input.targetUserId ?? null,
        role_id: input.roleId ?? null,
        before_data: input.before === undefined ? null : JSON.stringify(input.before),
        proposed_data: JSON.stringify(input.proposed),
        reason: input.reason,
        requested_by: actor.userId,
      })
      .execute();

    await this.audit.record(tx, {
      actor,
      eventType: 'APPROVAL_REQUESTED',
      objectTable: 'iam.approval_request',
      objectId: requestId,
      approvalRequestId: requestId,
      after: { request_type: input.type, reason: input.reason },
    });
    return requestId;
  }

  /** `submit` in a transaction of its own, for callers that have nothing else to write. */
  async submitNow(actor: Actor, input: SubmitInput): Promise<string> {
    return guardIam(() => withTx(this.db, (tx) => this.submit(tx, actor, input)));
  }

  async list(
    filter: ApprovalFilter,
    viewer: Viewer,
  ): Promise<{ items: readonly ApprovalListItem[]; total: number }> {
    const perms = [...viewer.permissions];
    const visible = sql<boolean>`(
      r.requested_by = ${viewer.userId}::uuid
      or exists (
        select 1 from iam.dict_request_type t
        where t.code = r.request_type
          and (t.approve_permission = any(${perms}::text[])
            or t.maker_permission = any(${perms}::text[]))))`;

    const base = () => {
      let q = this.db.selectFrom('iam.approval_request as r').where(visible);
      if (filter.status) q = q.where('r.status', '=', filter.status);
      if (filter.type) q = q.where('r.request_type', '=', filter.type);
      if (filter.mineOnly) q = q.where('r.requested_by', '=', viewer.userId);
      return q;
    };

    const rows = await base()
      .innerJoin('iam.dict_request_type as t', 't.code', 'r.request_type')
      .innerJoin('iam.user_account as mk', 'mk.user_id', 'r.requested_by')
      .leftJoin('iam.user_account as dc', 'dc.user_id', 'r.decided_by')
      .leftJoin('customer.customer as c', 'c.customer_id', 'r.customer_id')
      .leftJoin('customer.whitelist_entry as e', 'e.entry_id', 'r.entry_id')
      .leftJoin('stp.deposit_transaction as d', 'd.txn_id', 'r.txn_id')
      .leftJoin('iam.user_account as tu', 'tu.user_id', 'r.target_user_id')
      .leftJoin('iam.role as ro', 'ro.role_id', 'r.role_id')
      .selectAll('r')
      .select([
        't.name as type_name',
        't.approve_permission',
        'mk.display_name as maker_name',
        'dc.display_name as decider_name',
        'c.customer_name',
        'e.label as entry_label',
        'd.provider_txn_id',
        'tu.username as target_username',
        'ro.name as role_name',
      ])
      .orderBy(sql`(r.status = 'PENDING')`, 'desc')
      .orderBy('r.requested_at', 'desc')
      .limit(filter.limit)
      .offset(filter.offset)
      .execute();

    const counted = await base()
      .select((eb) => eb.fn.countAll<string>().as('n'))
      .executeTakeFirstOrThrow();

    const items = rows.map((r) => {
      const proposed =
        typeof r.proposed_data === 'object' &&
        r.proposed_data !== null &&
        !Array.isArray(r.proposed_data)
          ? r.proposed_data
          : {};
      const proposedName = proposed['username'];
      // A manual entry has no record to point at yet: its transaction number says which it is.
      const entry = proposed['payload'];
      const entryTxn =
        typeof entry === 'object' && entry !== null
          ? (entry as Record<string, unknown>)['transactionId']
          : undefined;
      // A local release of a risk review names the item it is about in `transaction_id`.
      const riskTxn = proposed['transaction_id'];
      const target =
        [
          r.customer_name,
          r.entry_label,
          r.provider_txn_id,
          r.target_username,
          r.role_name,
          typeof proposedName === 'string' ? proposedName : undefined,
          typeof entryTxn === 'string' ? entryTxn : undefined,
          typeof riskTxn === 'string' ? riskTxn : undefined,
        ]
          .filter((x): x is string => typeof x === 'string' && x !== '')
          .join(' · ') || null;
      const pending = r.status === 'PENDING';
      return {
        row: r as unknown as ApprovalRequestRow,
        typeName: r.type_name,
        requestedByName: r.maker_name,
        decidedByName: r.decider_name,
        target,
        canDecide:
          pending &&
          r.requested_by !== viewer.userId &&
          viewer.permissions.includes(r.approve_permission),
        canCancel: pending && r.requested_by === viewer.userId,
      };
    });
    return { items, total: Number(counted.n) };
  }

  /** How many requests wait for this viewer to decide: the badge on the menu. */
  async pendingForMe(viewer: Viewer): Promise<number> {
    const perms = [...viewer.permissions];
    const { rows } = await sql<{ n: string }>`
      select count(*)::text as n
      from iam.approval_request r
      join iam.dict_request_type t on t.code = r.request_type
      where r.status = 'PENDING'
        and r.requested_by <> ${viewer.userId}::uuid
        and t.approve_permission = any(${perms}::text[])`.execute(this.db);
    return Number(rows[0]?.n ?? 0);
  }

  /**
   * Approves a request and makes the change, in one transaction.
   *
   * Everything either happens or does not: if the change is refused (the database has the last
   * word), the request stays PENDING and the approver is told why. Returns whatever the handler
   * says should be shown once.
   */
  async approve(
    requestId: string,
    note: string | undefined,
    actor: Actor,
  ): Promise<{ readonly type: string; readonly result: Record<string, unknown> | undefined }> {
    const decided = await guardIam(() =>
      withTx(this.db, async (tx) => {
        const request = await this.lockPending(tx, requestId);
        this.assertMayDecide(request, actor.userId, 'approve');
        await this.assertPermission(tx, actor.userId, request.request_type);

        const handler = this.handlers.get(request.request_type);
        if (!handler) {
          throw new ApiError(
            501,
            'NO_HANDLER',
            `Approving ${request.request_type} is not available yet.`,
          );
        }

        // The decision first: the schema looks for an APPROVED request decided in THIS
        // transaction when the change below is written.
        await tx
          .updateTable('iam.approval_request')
          .set({ status: 'APPROVED', decided_by: actor.userId, decision_note: note ?? null })
          .where('request_id', '=', requestId)
          .execute();
        await this.audit.record(tx, {
          actor,
          eventType: 'APPROVAL_APPROVED',
          objectTable: 'iam.approval_request',
          objectId: requestId,
          approvalRequestId: requestId,
          detail: { request_type: request.request_type, ...(note ? { note } : {}) },
        });

        const result = await handler.apply(tx, request, actor);
        this.log.log(
          { requestId, type: request.request_type, approver: actor.userId },
          'approval request approved',
        );
        return { type: request.request_type, result };
      }),
    );
    try {
      this.handlers.get(decided.type)?.afterCommit?.(decided.result);
    } catch (err: unknown) {
      this.log.error({ requestId, err }, 'work after an approval failed; the decision stands');
    }
    return decided;
  }

  async reject(requestId: string, note: string, actor: Actor): Promise<void> {
    await guardIam(() =>
      withTx(this.db, async (tx) => {
        const request = await this.lockPending(tx, requestId);
        this.assertMayDecide(request, actor.userId, 'reject');
        await this.assertPermission(tx, actor.userId, request.request_type);
        await tx
          .updateTable('iam.approval_request')
          .set({ status: 'REJECTED', decided_by: actor.userId, decision_note: note })
          .where('request_id', '=', requestId)
          .execute();
        await this.audit.record(tx, {
          actor,
          eventType: 'APPROVAL_REJECTED',
          objectTable: 'iam.approval_request',
          objectId: requestId,
          approvalRequestId: requestId,
          detail: { request_type: request.request_type, note },
        });
      }),
    );
  }

  /** Only the person who asked can withdraw a request. */
  async cancel(requestId: string, actor: Actor): Promise<void> {
    await guardIam(() =>
      withTx(this.db, async (tx) => {
        const request = await this.lockPending(tx, requestId);
        if (request.requested_by !== actor.userId) {
          throw new ApiError(
            403,
            'NOT_YOUR_REQUEST',
            'Only the person who made a request can cancel it.',
          );
        }
        await tx
          .updateTable('iam.approval_request')
          .set({ status: 'CANCELLED', decided_by: actor.userId })
          .where('request_id', '=', requestId)
          .execute();
        await this.audit.record(tx, {
          actor,
          eventType: 'APPROVAL_CANCELLED',
          objectTable: 'iam.approval_request',
          objectId: requestId,
          approvalRequestId: requestId,
          detail: { request_type: request.request_type },
        });
      }),
    );
  }

  private async lockPending(tx: Tx, requestId: string): Promise<ApprovalRequestRow> {
    const row = await tx
      .selectFrom('iam.approval_request')
      .selectAll()
      .where('request_id', '=', requestId)
      .forUpdate()
      .executeTakeFirst();
    if (!row) throw new ApiError(404, 'REQUEST_NOT_FOUND', `No request with id ${requestId}.`);
    if (row.status !== 'PENDING') {
      throw new ApiError(
        409,
        'REQUEST_ALREADY_DECIDED',
        `This request is already ${row.status.toLowerCase()}.`,
      );
    }
    return row as unknown as ApprovalRequestRow;
  }

  private assertMayDecide(
    request: ApprovalRequestRow,
    userId: string,
    verb: 'approve' | 'reject',
  ): void {
    if (request.requested_by === userId) {
      throw new ApiError(
        403,
        'CANNOT_DECIDE_OWN_REQUEST',
        `You cannot ${verb} your own request. Another person has to.`,
      );
    }
  }

  private async assertPermission(tx: Tx, userId: string, type: string): Promise<void> {
    const t = await tx
      .selectFrom('iam.dict_request_type')
      .select(['approve_permission', 'name'])
      .where('code', '=', type)
      .executeTakeFirstOrThrow();
    const may = await sql<{ ok: boolean }>`
      select iam.has_permission(${userId}::uuid, ${t.approve_permission}) as ok`.execute(tx);
    if (!may.rows[0]?.ok) {
      throw new ApiError(
        403,
        'PERMISSION_DENIED',
        `You do not have permission to decide: ${t.name}.`,
      );
    }
  }
}
