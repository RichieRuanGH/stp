import { Injectable, type OnModuleInit } from '@nestjs/common';
import { ApprovalsService } from '../iam/approvals/approvals.service';
import { ManualEntryService } from './manual-entry.service';

/**
 * What approving a manual entry does: stores the entry the maker asked for, as theirs, in the
 * approver's transaction. Then, once that has committed, starts processing the deposit it made.
 */
@Injectable()
export class ManualEntryApprovalHandler implements OnModuleInit {
  constructor(
    private readonly approvals: ApprovalsService,
    private readonly manualEntry: ManualEntryService,
  ) {}

  onModuleInit(): void {
    this.approvals.register({
      type: 'MANUAL_ENTRY',
      apply: async (tx, request) => {
        const stored = await this.manualEntry.approveEntry(tx, request);
        return { txnId: stored.txnId, rawMessageId: stored.rawMessageId };
      },
      afterCommit: (result) => {
        const txnId = result?.['txnId'];
        if (typeof txnId === 'string') this.manualEntry.kick(txnId);
      },
    });
  }
}
