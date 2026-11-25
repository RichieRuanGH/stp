import type { Tx } from '../../../common/db/db';
import type { Json } from '../../../common/db/types';
import type { AuditActor } from '../../../common/audit/audit.service';

/** `iam.dict_request_type`. */
export const REQUEST_TYPES = [
  'CUSTOMER_CREATE',
  'CUSTOMER_UPDATE',
  'WHITELIST_CREATE',
  'WHITELIST_UPDATE',
  'DEPOSIT_ASSIGN_CUSTOMER',
  'MANUAL_CONFIRM',
  'USER_CREATE',
  'USER_REACTIVATE',
  'ROLE_GRANT',
  'CREDENTIAL_RESET',
  'MANUAL_ENTRY',
  'WITHDRAWAL_ENTRY',
  'RISK_OVERRIDE',
] as const;

export type RequestType = (typeof REQUEST_TYPES)[number];

/** A row of `iam.approval_request`. */
export interface ApprovalRequestRow {
  readonly request_id: string;
  readonly request_type: string;
  readonly status: string;
  readonly customer_id: string | null;
  readonly entry_id: string | null;
  readonly txn_id: string | null;
  readonly target_user_id: string | null;
  readonly role_id: string | null;
  readonly before_data: Json | null;
  readonly proposed_data: Json;
  readonly reason: string;
  readonly requested_by: string;
  readonly requested_at: Date;
  readonly expires_at: Date | null;
  readonly decided_by: string | null;
  readonly decided_at: Date | null;
  readonly decision_note: string | null;
}

/** What `ApprovalsService.submit` needs to open a request. */
export interface SubmitInput {
  readonly type: RequestType;
  readonly reason: string;
  readonly customerId?: string;
  readonly entryId?: string;
  readonly txnId?: string;
  readonly targetUserId?: string;
  readonly roleId?: string;
  readonly before?: Json;
  readonly proposed: Json;
}

/**
 * What approving a request actually does.
 *
 * Approving is not a flag: it is the change itself, made in the same transaction as the decision,
 * because the database refuses the change unless an approved request for exactly it was decided in
 * that transaction (`iam.require_approved`). So every request type has a handler, registered by
 * the module that owns the thing being changed. It runs after the request is marked APPROVED and
 * returns anything the approver should see once (a temporary password).
 */
export interface ApprovalHandler {
  readonly type: RequestType;
  apply(
    tx: Tx,
    request: ApprovalRequestRow,
    actor: AuditActor & { readonly userId: string },
  ): Promise<Record<string, unknown> | undefined>;
  /**
   * Work that must wait until the decision has committed (starting to process a deposit that
   * only exists once it has). Never throws into the approval: a failure here loses nothing the
   * schedule would not pick up.
   */
  afterCommit?(result: Record<string, unknown> | undefined): void;
}
