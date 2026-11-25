import { Injectable, type OnModuleInit } from '@nestjs/common';
import { AuditService } from '../../common/audit/audit.service';
import { ApprovalsService } from '../iam/approvals/approvals.service';
import type { ReviewSubject } from '../risk-core/risk-review.repository';
import { RiskReviewService } from '../risk-core/risk-review.service';
import { RiskActionsService } from './risk-actions.service';
import { RiskApplyService } from './risk-apply.service';

/**
 * What approving a local release does: re-checks that it is still allowed, in the approver's own
 * transaction, then records the release on the review.
 *
 * There is deliberately no other path: no "just do it" branch, so no setting can let one person
 * release alone. The `iam.approval_policy` row for this type is only an on/off switch for whether
 * a local release can be asked for at all (`RiskActionsService.assertOverrideEligible`, checked
 * when it is asked for and again here); on or off, it never changes how many people are needed.
 * The database insists on two too: `risk.risk_review` refuses a local release that has no
 * RISK_OVERRIDE request approved in the same transaction.
 */
@Injectable()
export class RiskOverrideHandler implements OnModuleInit {
  constructor(
    private readonly approvals: ApprovalsService,
    private readonly actions: RiskActionsService,
    private readonly risk: RiskReviewService,
    private readonly audit: AuditService,
    private readonly apply: RiskApplyService,
  ) {}

  onModuleInit(): void {
    this.approvals.register({
      type: 'RISK_OVERRIDE',
      apply: async (tx, request, actor) => {
        const proposed = request.proposed_data as {
          review_id?: string;
          payload_hash?: string;
          subject?: { kind?: 'DEPOSIT' | 'WITHDRAWAL'; id?: string };
        };
        const { review_id: reviewId, payload_hash: payloadHash, subject: s } = proposed;
        if (
          !reviewId ||
          !payloadHash ||
          !s?.id ||
          (s.kind !== 'DEPOSIT' && s.kind !== 'WITHDRAWAL')
        ) {
          throw new Error('a RISK_OVERRIDE request must name its review, hash and subject');
        }
        const subject: ReviewSubject =
          s.kind === 'DEPOSIT'
            ? { kind: 'DEPOSIT', txnId: s.id }
            : { kind: 'WITHDRAWAL', withdrawalId: s.id };
        await this.actions.assertOverrideEligible(tx, subject, { reviewId, payloadHash });
        await this.risk.decideLocal(tx, {
          reviewId,
          approvalRequestId: request.request_id,
          reason: request.reason,
        });
        await this.audit.record(tx, {
          actor,
          eventType: 'RISK_OVERRIDE_APPROVED',
          objectTable: 'risk.risk_review',
          objectId: reviewId,
          approvalRequestId: request.request_id,
          detail: { subject: s, requestedBy: request.requested_by, reason: request.reason },
        });
        return { reviewId };
      },
      // After the commit: the review is released; move the item along without waiting for the next tick.
      afterCommit: () => this.apply.kick(),
    });
  }
}
