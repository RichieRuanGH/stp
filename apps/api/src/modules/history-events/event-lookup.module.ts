import { Module } from '@nestjs/common';
import { AccountEventsModule } from '../account-events/account-events.module';
import { TransferEventLookup } from './transfer-event-lookup.service';

/**
 * "Is this transfer on Integral?", for the code that sends transfers (crediting, withdrawals).
 *
 * Separate from `HistoryEventsModule` on purpose: that module imports `StpModule` (to refresh
 * balances), and `StpModule` needs this one, so the lookup cannot live inside it.
 */
@Module({
  imports: [AccountEventsModule],
  providers: [TransferEventLookup],
  exports: [TransferEventLookup],
})
export class EventLookupModule {}
