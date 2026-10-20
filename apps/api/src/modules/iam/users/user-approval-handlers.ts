import { Injectable, type OnModuleInit } from '@nestjs/common';
import type { ApprovalRequestRow } from '../approvals/approval-types';
import { ApprovalsService } from '../approvals/approvals.service';
import { UserChanges, type NewUser } from './user-changes';

/**
 * What approving each user-related request does: the same change `UserChanges` makes at once when
 * the kind is set to LOG_ONLY, made here by the approver's transaction and written in the maker's
 * name. Registered with the approval queue at start-up.
 */
@Injectable()
export class UserApprovalHandlers implements OnModuleInit {
  constructor(
    private readonly approvals: ApprovalsService,
    private readonly changes: UserChanges,
  ) {}

  onModuleInit(): void {
    const { approvals, changes } = this;
    const target = (request: ApprovalRequestRow): string => {
      if (!request.target_user_id) throw new Error('request has no target user');
      return request.target_user_id;
    };

    approvals.register({
      type: 'USER_CREATE',
      apply: (tx, request, actor) =>
        changes.applyCreate(
          tx,
          request.proposed_data as unknown as NewUser,
          request.requested_by,
          actor,
          request.request_id,
        ),
    });
    approvals.register({
      type: 'USER_REACTIVATE',
      apply: (tx, request, actor) =>
        changes.applyReactivate(tx, target(request), actor, request.request_id),
    });
    approvals.register({
      type: 'ROLE_GRANT',
      apply: (tx, request, actor) =>
        changes.applyGrantRole(
          tx,
          target(request),
          request.role_id as string,
          actor,
          request.request_id,
        ),
    });
    approvals.register({
      type: 'CREDENTIAL_RESET',
      apply: (tx, request, actor) =>
        changes.applyResetCredential(tx, target(request), actor, request.request_id),
    });
  }
}
