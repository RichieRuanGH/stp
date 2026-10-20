import { Module } from '@nestjs/common';
import { CustomersModule } from '../customers/customers.module';
import { IamModule } from '../iam/iam.module';
import { RawModule } from '../raw/raw.module';
import { StpModule } from '../stp/stp.module';
import { DepositsController } from './deposits.controller';
import { DepositsService } from './deposits.service';
import { ManualEntryApprovalHandler } from './manual-entry-approval-handler';
import { ManualEntryService } from './manual-entry.service';

/**
 * The operator-facing side of deposits: reading them, and the one way a person creates one.
 *
 * It does not produce deposits itself and does not process them. Manual entry delegates to
 * `IntakeService` — which is why `RawModule` is imported — and the two Waiting Confirm actions
 * delegate to `ResolveService`, which is why `StpModule` is. What lives here is the HTTP surface
 * an operator touches; the rules behind these routes live with the status machine.
 */
@Module({
  imports: [RawModule, StpModule, CustomersModule, IamModule],
  controllers: [DepositsController],
  providers: [DepositsService, ManualEntryService, ManualEntryApprovalHandler],
  exports: [DepositsService, ManualEntryService],
})
export class DepositsModule {}
