import { Injectable, type OnModuleInit } from '@nestjs/common';
import { ApprovalsService } from '../iam/approvals/approvals.service';
import { ResolveService } from './resolve.service';

/**
 * What approving a manual confirmation does: the confirmation itself, made by the approver's
 * transaction, in the maker's name, citing the request and its approver. The same code a
 * confirmation made at once runs (`ResolveService.applyConfirm`).
 */
@Injectable()
export class ResolveApprovalHandlers implements OnModuleInit {
  constructor(
    private readonly approvals: ApprovalsService,
    private readonly resolve: ResolveService,
  ) {}

  onModuleInit(): void {
    const { approvals, resolve } = this;
    approvals.register({
      type: 'MANUAL_CONFIRM',
      apply: async (tx, request, actor) => {
        const proposed = request.proposed_data as { rooroo_deposit_id?: string };
        const txnId = request.txn_id as string;
        await resolve.applyConfirm(
          tx,
          txnId,
          proposed.rooroo_deposit_id as string,
          request.requested_by,
          actor,
          { requestId: request.request_id, approvedBy: actor.userId },
        );
        return { txnId };
      },
    });
  }
}
