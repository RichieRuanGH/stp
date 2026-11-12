import { Module } from '@nestjs/common';
import { AccountEventsModule } from '../account-events/account-events.module';
import { StpModule } from '../stp/stp.module';
import { HistoryEventJob } from './history-event.job';
import { HistoryEventQueryService } from './history-event-query.service';
import { HistoryEventSyncService } from './history-event-sync.service';
import { HistoryEventsController } from './history-events.controller';

/**
 * The deposit and withdrawal events Integral holds for our customers: stored in
 * `stp.history_event`, shown and exported on the console's History Events page, kept fresh by the
 * Update button, the page's 60-minute rule and a 03:00 job.
 *
 * Imports `StpModule` for `LedgerBalanceService` (an account that gets new events has its balances
 * refreshed). Nothing imports this module except `AppModule`; what crediting and withdrawals need
 * from the events lives in `EventLookupModule`, so no import goes round in a circle.
 */
@Module({
  imports: [AccountEventsModule, StpModule],
  controllers: [HistoryEventsController],
  providers: [HistoryEventSyncService, HistoryEventQueryService, HistoryEventJob],
})
export class HistoryEventsModule {}
