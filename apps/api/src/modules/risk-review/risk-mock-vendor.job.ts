import { Inject, Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { sql } from 'kysely';
import { uuidv7 } from 'uuidv7';
import { DATABASE, type Database } from '../../common/db/db';
import { APP_CONFIG, type AppConfig } from '../../config/app-config';

/**
 * A stand-in for the external risk party, for development only (`RISK_MODE=mock`).
 *
 * It reads the same view the real risk party reads and answers through the same inbox, with the
 * same columns. It never writes `risk.risk_review`, so every answer goes through the real
 * `RiskDecisionApplier`: what it exercises is the code that will meet the real thing. The
 * configuration refuses `mock` in production, because this job approves everything it sees.
 *
 *  approve   approve every review, quoting the hash back
 *  reject    reject every review
 *  silent    answer nothing, so reviews time out
 *  mismatch  approve, but quote a hash that is not ours
 */
@Injectable()
export class RiskMockVendorJob {
  private readonly log = new Logger(RiskMockVendorJob.name);

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  @Cron('*/10 * * * * *', { name: 'risk-mock-vendor' })
  async run(): Promise<void> {
    if (this.config.riskMode !== 'mock' || !this.config.riskJobsEnabled) return;
    try {
      await this.runOnce();
    } catch (err) {
      this.log.error({ err }, 'stand-in risk party failed');
    }
  }

  /**
   * Answers every open review and confirms every completion report it has not answered yet.
   * Returns how many answers it wrote.
   */
  async runOnce(): Promise<number> {
    const scenario = this.config.riskMockScenario;
    if (scenario === 'silent') return 0;
    return (await this.answerReviews(scenario)) + (await this.confirmReports(scenario));
  }

  private async answerReviews(scenario: 'approve' | 'reject' | 'mismatch'): Promise<number> {
    const { rows } = await sql<{ request_no: string; payload_hash: string }>`
      select v.request_no, v.payload_hash from risk.v_open_review v
       where not exists (select 1 from risk.review_decision_inbox i where i.request_no = v.request_no)`.execute(
      this.db,
    );
    for (const r of rows) {
      const decision = scenario === 'reject' ? 'REJECTED' : 'APPROVED';
      await sql`
        insert into risk.review_decision_inbox
          (request_no, decision, reason, vendor_ref, payload_hash, vendor_event_id)
        values (${r.request_no}, ${decision}, ${decision === 'REJECTED' ? 'rejected by the stand-in' : null},
                ${decision === 'APPROVED' ? `mock-${uuidv7()}` : null},
                ${scenario === 'mismatch' ? '0'.repeat(64) : r.payload_hash}, ${`mock-${uuidv7()}`})
        on conflict do nothing`.execute(this.db);
    }
    return rows.length;
  }

  /** Confirms completion reports: approve confirms, reject reports a discrepancy, mismatch quotes the wrong hash. */
  private async confirmReports(scenario: 'approve' | 'reject' | 'mismatch'): Promise<number> {
    const { rows } = await sql<{ request_no: string; report_hash: string }>`
      select v.request_no, v.report_hash from risk.v_completion_report v
       where not exists (select 1 from risk.completion_ack_inbox i where i.request_no = v.request_no)`.execute(
      this.db,
    );
    for (const r of rows) {
      const ack = scenario === 'reject' ? 'DISCREPANCY' : 'CONFIRMED';
      await sql`
        insert into risk.completion_ack_inbox (request_no, ack, reason, report_hash, vendor_event_id)
        values (${r.request_no}, ${ack}, ${ack === 'DISCREPANCY' ? 'discrepancy raised by the stand-in' : null},
                ${scenario === 'mismatch' ? '0'.repeat(64) : r.report_hash}, ${`mock-${uuidv7()}`})
        on conflict do nothing`.execute(this.db);
    }
    return rows.length;
  }
}
