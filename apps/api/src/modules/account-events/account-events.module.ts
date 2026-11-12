import { Module } from '@nestjs/common';
import { RooRooExModule } from '../rooroo-ex/rooroo-ex.module';
import { AccountEventsService } from './account-events.service';

/**
 * Reading Integral's deposit and withdrawal events, as a module of its own so any feature can
 * import it. It depends on the RooRooEx client only; it knows nothing of the database, the history
 * table or the transfers that may need the events.
 */
@Module({
  imports: [RooRooExModule],
  providers: [AccountEventsService],
  exports: [AccountEventsService],
})
export class AccountEventsModule {}
