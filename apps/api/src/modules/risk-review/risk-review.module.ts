import { Module } from '@nestjs/common';
import { IamModule } from '../iam/iam.module';
import { RiskCoreModule } from '../risk-core/risk-core.module';
import { StpModule } from '../stp/stp.module';
import { WithdrawalsModule } from '../withdrawals/withdrawals.module';
import { CompletionReportService } from './completion-report.service';
import { RiskActionsService } from './risk-actions.service';
import { RiskApplyService } from './risk-apply.service';
import { RiskDecisionApplier } from './risk-decision.applier';
import { RiskInboxJob } from './risk-inbox.job';
import { RiskMockVendorJob } from './risk-mock-vendor.job';
import { RiskOverrideHandler } from './risk-override.handler';
import { RiskQueryService } from './risk-query.service';
import { RiskReviewController } from './risk-review.controller';
import { RiskTimeoutJob } from './risk-timeout.job';

/**
 * The external risk review: the jobs that read the risk party's answers and time reviews out, and
 * (added task by task) the step that applies decisions to deposits, the completion reports, the
 * local release, the actions and the endpoints.
 *
 * `RiskCoreModule` holds the part `stp` and `withdrawals` need inside their own transactions, so
 * those modules never import this one and there is no cycle.
 */
@Module({
  imports: [RiskCoreModule, StpModule, WithdrawalsModule, IamModule],
  controllers: [RiskReviewController],
  providers: [
    RiskQueryService,
    RiskDecisionApplier,
    RiskInboxJob,
    RiskTimeoutJob,
    RiskMockVendorJob,
    RiskApplyService,
    CompletionReportService,
    RiskActionsService,
    RiskOverrideHandler,
  ],
  exports: [RiskDecisionApplier, RiskApplyService, RiskActionsService],
})
export class RiskReviewModule {}
