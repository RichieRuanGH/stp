import { Inject, Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { uuidv7 } from 'uuidv7';
import { APP_CONFIG, type AppConfig } from '../../config/app-config';
import { CreditingService } from './crediting.service';
import { MatchEngineService } from './match-engine.service';

/**
 * Runs the match engine every five minutes.
 *
 * Without this nothing ever calls `runOnce`, so a deposit entered in the console stays NEW for
 * ever — the whole pipeline looks built and does not actually move. The schedule is what makes
 * it a pipeline rather than a library.
 *
 * Two runs overlapping is safe by construction: claiming uses `FOR UPDATE SKIP LOCKED` and
 * re-checks the status after the lock, so a slow run and the next tick take disjoint work.
 * The guard below is belt and braces against piling up runs when one is unusually slow.
 */
@Injectable()
export class MatchEngineJob {
  private readonly log = new Logger(MatchEngineJob.name);
  private running = false;

  constructor(
    private readonly engine: MatchEngineService,
    private readonly crediting: CreditingService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /** Every five minutes on the minute, as the console's own copy promises operators. */
  @Cron('0 */5 * * * *', { name: 'match-engine' })
  async run(): Promise<void> {
    if (!this.config.matchEngineEnabled) return;
    if (this.running) {
      // A previous tick is still going. Skipping is right: the work it has not reached is
      // still NEW and the next tick will take it.
      this.log.warn('previous match run still going; skipping this tick');
      return;
    }

    this.running = true;
    const runId = uuidv7();
    try {
      await this.engine.runOnce(runId);
      // Then credit what is matched — including what this run just matched — in the same tick.
      await this.crediting.runOnce(runId);
    } catch (err) {
      /**
       * Never rethrown. An unhandled rejection from a scheduled job takes the whole process
       * down in Node, which would turn one bad run into an outage. The next tick retries, and
       * any deposit this run claimed comes back when its lease expires.
       */
      this.log.error({ runId, err }, 'match run failed');
    } finally {
      this.running = false;
    }
  }
}
