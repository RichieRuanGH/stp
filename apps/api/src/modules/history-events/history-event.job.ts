import { Inject, Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { APP_CONFIG, type AppConfig } from '../../config/app-config';
import { utcDate } from '../account-events/account-events.service';
import { HistoryEventSyncService } from './history-event-sync.service';

/** How far back the nightly run reads, so an event missed by the day's refreshes is still caught. */
export const NIGHTLY_DAYS_BACK = 3;

/**
 * At 03:00 server time: reads every customer account's events from three days ago (UTC date) on.
 * Off wherever the match engine is off. Never rethrows, as the other jobs: an unhandled rejection
 * from a scheduled job takes the process down.
 */
@Injectable()
export class HistoryEventJob {
  private readonly log = new Logger(HistoryEventJob.name);
  private running = false;

  constructor(
    private readonly sync: HistoryEventSyncService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  @Cron('0 0 3 * * *', { name: 'history-events-backfill' })
  async run(): Promise<void> {
    if (!this.config.matchEngineEnabled) return;
    if (this.running) {
      this.log.warn('previous history events run still going; skipping this one');
      return;
    }
    this.running = true;
    try {
      const summary = await this.sync.refreshFrom(
        utcDate(new Date(), NIGHTLY_DAYS_BACK),
        'NIGHTLY',
      );
      this.log.log(
        {
          ledgers: summary.ledgers,
          events: summary.events,
          inserted: summary.inserted,
          failures: summary.failures.length,
        },
        'history events backfill finished',
      );
    } catch (err) {
      this.log.error({ err }, 'history events backfill failed');
    } finally {
      this.running = false;
    }
  }
}
