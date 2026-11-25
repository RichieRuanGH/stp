import { Module } from '@nestjs/common';
import { EventLookupModule } from '../history-events/event-lookup.module';
import { IamModule } from '../iam/iam.module';
import { RiskCoreModule } from '../risk-core/risk-core.module';
import { RooRooExModule } from '../rooroo-ex/rooroo-ex.module';
import { CreditingService } from './crediting.service';
import { DepositProcessor } from './deposit-processor';
import { LedgerBalanceService } from './ledger-balance.service';
import { MatchEngineJob } from './match-engine.job';
import { MatchEngineService } from './match-engine.service';
import { ResolveApprovalHandlers } from './resolve-approval-handlers';
import { ResolveService } from './resolve.service';
import { StatusService } from './status.service';

/**
 * The STP processing core: the status machine, the match engine and crediting (上分).
 *
 * `MatchEngineJob` runs the engine every five minutes. Without it nothing calls `runOnce` and
 * a deposit stays NEW for ever, so the schedule is what makes this a pipeline rather than a
 * library.
 *
 * No controller yet: `POST /api/v1/stp/match-runs`, the admin-triggered run for demos, needs
 * an admin permission and is not required for the pipeline to work.
 */
@Module({
  imports: [RooRooExModule, IamModule, EventLookupModule, RiskCoreModule],
  providers: [
    StatusService,
    MatchEngineService,
    CreditingService,
    DepositProcessor,
    MatchEngineJob,
    ResolveService,
    ResolveApprovalHandlers,
    LedgerBalanceService,
  ],
  exports: [
    StatusService,
    MatchEngineService,
    CreditingService,
    DepositProcessor,
    ResolveService,
    LedgerBalanceService,
  ],
})
export class StpModule {}
