import { RiskCoreModule } from '../risk-core/risk-core.module';
import { Module } from '@nestjs/common';
import { EventLookupModule } from '../history-events/event-lookup.module';
import { IamModule } from '../iam/iam.module';
import { RooRooExModule } from '../rooroo-ex/rooroo-ex.module';
import { StpModule } from '../stp/stp.module';
import { EntryLockService } from './entry-lock.service';
import { EntrySessionService } from './entry-session.service';
import { EntrySessionsController } from './entry-sessions.controller';
import { WithdrawalApprovalHandler } from './withdrawal-approval-handler';
import { WithdrawalBalanceService } from './withdrawal-balance.service';
import { WithdrawalJob } from './withdrawal.job';
import { WithdrawalProcessor } from './withdrawal-processor';
import { WithdrawalSenderService } from './withdrawal-sender.service';
import { WithdrawalService } from './withdrawal.service';
import { WithdrawalsController } from './withdrawals.controller';

/**
 * Withdrawals entered by hand and debited from the customer's RooRooEx account (下分).
 *
 * Mirrors the deposit side's shape (an order, its history, its calls to RooRooEx) but shares none
 * of its tables or files: see `docs/superpowers/specs/2026-11-05-withdrawal-manual-entry-design.md`.
 */
@Module({
  imports: [RooRooExModule, IamModule, EventLookupModule, StpModule, RiskCoreModule],
  controllers: [EntrySessionsController, WithdrawalsController],
  providers: [
    EntryLockService,
    WithdrawalBalanceService,
    EntrySessionService,
    WithdrawalService,
    WithdrawalApprovalHandler,
    WithdrawalSenderService,
    WithdrawalProcessor,
    WithdrawalJob,
  ],
  exports: [
    EntryLockService,
    WithdrawalBalanceService,
    EntrySessionService,
    WithdrawalService,
    WithdrawalProcessor,
  ],
})
export class WithdrawalsModule {}
