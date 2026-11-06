import { Injectable, type OnModuleInit } from '@nestjs/common';
import { ApprovalsService } from '../iam/approvals/approvals.service';
import { WithdrawalService } from './withdrawal.service';

/**
 * What approving a manual withdrawal does: stores the order the maker asked for, as theirs, in the
 * approver's transaction.
 */
@Injectable()
export class WithdrawalApprovalHandler implements OnModuleInit {
  constructor(
    private readonly approvals: ApprovalsService,
    private readonly withdrawals: WithdrawalService,
  ) {}

  onModuleInit(): void {
    this.approvals.register({
      type: 'WITHDRAWAL_ENTRY',
      apply: async (tx, request, actor) => {
        const stored = await this.withdrawals.approveEntry(tx, request, actor);
        return { withdrawalId: stored.withdrawalId };
      },
      afterCommit: (result) => {
        const id = result?.['withdrawalId'];
        if (typeof id === 'string') this.withdrawals.kick(id);
      },
    });
  }
}
