import { Module } from '@nestjs/common';
import { IamModule } from '../iam/iam.module';
import { RooRooExModule } from '../rooroo-ex/rooroo-ex.module';
import { StpModule } from '../stp/stp.module';
import { CustomerCleanupJob } from './customer-cleanup.job';
import { CustomerCleanupService } from './customer-cleanup.service';
import { BusinessApprovalHandlers } from './business-approval-handlers';
import { CustomersController } from './customers.controller';
import { CustomersService } from './customers.service';
import { RooRooCustomerSyncService } from './rooroo-customer-sync.service';
import { WhitelistController } from './whitelist.controller';
import { WhitelistService } from './whitelist.service';

/**
 * The customer book, and later the whitelist that hangs off it.
 *
 * The guide's repository layout lists `customers/` and `whitelist/` as separate modules. They
 * are one module here because they are one business area over one schema: a whitelist entry
 * belongs to a customer, both carry the same `change_log` and audit triggers, and
 * `customer.change_log` is written by both. Splitting them would mean one module writing
 * another's table, which is the thing the guide's own rule forbids.
 */
@Module({
  imports: [StpModule, RooRooExModule, IamModule],
  controllers: [CustomersController, WhitelistController],
  providers: [
    CustomersService,
    WhitelistService,
    RooRooCustomerSyncService,
    BusinessApprovalHandlers,
    CustomerCleanupService,
    CustomerCleanupJob,
  ],
  exports: [CustomersService, WhitelistService, RooRooCustomerSyncService, CustomerCleanupService],
})
export class CustomersModule {}
