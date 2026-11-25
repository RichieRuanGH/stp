import { Inject, Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { sql } from 'kysely';
import { DATABASE, type Database } from '../../common/db/db';
import { APP_CONFIG, type AppConfig } from '../../config/app-config';

/**
 * Times out reviews the risk party has not answered by their `expires_at`.
 *
 * Counted from when the review was opened, so a review the risk party never even read times out
 * too. Writes only `risk`; the deposit moves to Waiting Confirm in `RiskApplyService`. It runs
 * whether or not the channel is switched on: a switched-off channel must end in a timeout, never
 * in a release.
 */
@Injectable()
export class RiskTimeoutJob {
  private readonly log = new Logger(RiskTimeoutJob.name);

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  @Cron('0 * * * * *', { name: 'risk-timeout' })
  async run(): Promise<void> {
    if (!this.config.riskJobsEnabled) return;
    try {
      const n = await this.runOnce();
      if (n > 0) this.log.log({ timedOut: n }, 'risk reviews timed out');
    } catch (err) {
      this.log.error({ err }, 'risk timeout run failed');
    }
  }

  /** Returns how many reviews were timed out. */
  async runOnce(): Promise<number> {
    const { rows } = await sql<{ review_id: string }>`
      update risk.risk_review set status = 'TIMEOUT'
       where status = 'SENT' and expires_at <= now()
      returning review_id`.execute(this.db);
    return rows.length;
  }
}
