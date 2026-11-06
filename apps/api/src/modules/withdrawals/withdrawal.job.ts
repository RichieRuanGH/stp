import { Inject, Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { uuidv7 } from 'uuidv7';
import { APP_CONFIG, type AppConfig } from '../../config/app-config';
import { WithdrawalSenderService } from './withdrawal-sender.service';

/**
 * Every five minutes: sends orders left PENDING (a process stopped between storing and sending)
 * and parks orders stuck PROCESSING for a person. Never rethrows, as `MatchEngineJob`: an
 * unhandled rejection from a scheduled job takes the process down.
 */
@Injectable()
export class WithdrawalJob {
  private readonly log = new Logger(WithdrawalJob.name);
  private running = false;

  constructor(
    private readonly sender: WithdrawalSenderService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  @Cron('0 */5 * * * *', { name: 'withdrawal-sweeper' })
  async run(): Promise<void> {
    if (!this.config.matchEngineEnabled) return;
    if (this.running) {
      this.log.warn('previous withdrawal run still going; skipping this tick');
      return;
    }
    this.running = true;
    try {
      await this.sender.runOnce(uuidv7());
    } catch (err) {
      this.log.error({ err }, 'withdrawal run failed; the next tick retries');
    } finally {
      this.running = false;
    }
  }
}
