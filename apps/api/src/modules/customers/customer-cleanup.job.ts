import { Inject, Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { uuidv7 } from 'uuidv7';
import { APP_CONFIG, type AppConfig } from '../../config/app-config';
import { CustomerCleanupService } from './customer-cleanup.service';

/**
 * Keeps the customer book clean in the background. Off wherever the match engine is off: a
 * process that is not meant to do background work does none.
 *
 *  - every five minutes (half a minute after the match engine ticks): switch off the whitelist
 *    entries of closed customers, so deposits arriving next never meet one that looks usable;
 *  - every hour: also delete closed customers past the retention time.
 */
@Injectable()
export class CustomerCleanupJob {
  private readonly log = new Logger(CustomerCleanupJob.name);
  private running = false;

  constructor(
    private readonly cleanup: CustomerCleanupService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  @Cron('30 */5 * * * *', { name: 'customer-entries-sweep' })
  async sweep(): Promise<void> {
    await this.guarded(() => this.cleanup.sweepEntries(uuidv7()));
  }

  @Cron('0 7 * * * *', { name: 'customer-cleanup' })
  async run(): Promise<void> {
    await this.guarded(() => this.cleanup.run(uuidv7()));
  }

  private async guarded(work: () => Promise<unknown>): Promise<void> {
    if (!this.config.matchEngineEnabled || this.running) return;
    this.running = true;
    try {
      await work();
    } catch (err: unknown) {
      // Never rethrown: an unhandled rejection from a scheduled job ends the process.
      this.log.error({ err }, 'customer cleanup failed');
    } finally {
      this.running = false;
    }
  }
}
