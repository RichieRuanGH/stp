import { Inject, Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { sql } from 'kysely';
import { DATABASE, type Database } from '../../common/db/db';
import { withTx } from '../../common/db/with-tx';
import { APP_CONFIG, type AppConfig } from '../../config/app-config';
import { CompletionReportService } from './completion-report.service';
import { RiskApplyService } from './risk-apply.service';
import { RiskDecisionApplier, type DecisionInboxRow } from './risk-decision.applier';

export interface InboxRunSummary {
  readonly processed: number;
  readonly failed: number;
}

/**
 * Reads what the risk party wrote into its inbox and applies it, a few seconds after it lands.
 *
 * One transaction per row, taking the row with `FOR UPDATE SKIP LOCKED`: two runs split the work
 * and never apply a row twice, and one row that blows up rolls back alone. A row that fails stays
 * PENDING for the next tick, but is skipped for the rest of this run so it cannot starve the others.
 * Nothing here is rethrown: an unhandled rejection in a scheduled job takes the process down.
 */
@Injectable()
export class RiskInboxJob {
  private readonly log = new Logger(RiskInboxJob.name);
  private running = false;

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly applier: RiskDecisionApplier,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    /** Told after answers land, so a deposit moves within seconds instead of at the next minute. */
    private readonly apply?: RiskApplyService,
    /** Takes the risk party's confirmations of completion reports. */
    private readonly reports?: CompletionReportService,
  ) {}

  @Cron('*/5 * * * * *', { name: 'risk-inbox' })
  async run(): Promise<void> {
    if (!this.config.riskJobsEnabled || this.running) return;
    this.running = true;
    try {
      await this.runOnce();
    } catch (err) {
      this.log.error({ err }, 'risk inbox run failed');
    } finally {
      this.running = false;
    }
  }

  /** Applies every pending decision row and confirmation; returns how many were applied and how many failed. */
  async runOnce(): Promise<InboxRunSummary> {
    const decisions = await this.processDecisions();
    const acks = await this.processAcks();
    return {
      processed: decisions.processed + acks.processed,
      failed: decisions.failed + acks.failed,
    };
  }

  private async processDecisions(): Promise<InboxRunSummary> {
    let cursor = 0;
    let processed = 0;
    let failed = 0;
    for (;;) {
      const before = cursor;
      try {
        const done = await withTx(this.db, async (tx) => {
          const { rows } = await sql<{
            inbox_id: string;
            request_no: string;
            decision: 'APPROVED' | 'REJECTED';
            reason: string | null;
            vendor_ref: string | null;
            payload_hash: string;
          }>`select inbox_id, request_no, decision, reason, vendor_ref, payload_hash
               from risk.review_decision_inbox
              where processing_state = 'PENDING' and inbox_id > ${cursor}
              order by inbox_id limit 1
                for update skip locked`.execute(tx);
          const r = rows[0];
          if (!r) return false;
          cursor = Number(r.inbox_id);
          const row: DecisionInboxRow = {
            inboxId: cursor,
            requestNo: r.request_no,
            decision: r.decision,
            reason: r.reason,
            vendorRef: r.vendor_ref,
            payloadHash: r.payload_hash,
          };
          const outcome = await this.applier.apply(tx, row);
          await sql`
            update risk.review_decision_inbox
               set processing_state = 'DONE', result = ${outcome.result},
                   review_id = ${outcome.reviewId}::uuid, processed_at = now()
             where inbox_id = ${cursor}`.execute(tx);
          return true;
        });
        if (!done) break;
        processed += 1;
      } catch (err) {
        failed += 1;
        // Failed before any row was taken (no connection, the query itself): there is no row to
        // skip, so trying again now would fail the same way, without end. Stop; the next tick tries.
        const taken = cursor !== before;
        this.log.error(
          { err, inboxId: cursor },
          'applying one risk answer failed; it stays pending',
        );
        if (!taken) break;
      }
    }
    if (processed > 0) this.apply?.kick();
    return { processed, failed };
  }

  /** The risk party's confirmations of completion reports. Same one-row-per-transaction rule. */
  private async processAcks(): Promise<InboxRunSummary> {
    if (!this.reports) return { processed: 0, failed: 0 };
    const reports = this.reports;
    let cursor = 0;
    let processed = 0;
    let failed = 0;
    for (;;) {
      const before = cursor;
      try {
        const done = await withTx(this.db, async (tx) => {
          const { rows } = await sql<{
            inbox_id: string;
            request_no: string;
            ack: 'CONFIRMED' | 'DISCREPANCY';
            reason: string | null;
            report_hash: string;
          }>`select inbox_id, request_no, ack, reason, report_hash
               from risk.completion_ack_inbox
              where processing_state = 'PENDING' and inbox_id > ${cursor}
              order by inbox_id limit 1
                for update skip locked`.execute(tx);
          const r = rows[0];
          if (!r) return false;
          cursor = Number(r.inbox_id);
          const outcome = await reports.applyAck(tx, {
            inboxId: cursor,
            requestNo: r.request_no,
            ack: r.ack,
            reason: r.reason,
            reportHash: r.report_hash,
          });
          await sql`
            update risk.completion_ack_inbox
               set processing_state = 'DONE', result = ${outcome.result},
                   report_id = ${outcome.reportId}::uuid, processed_at = now()
             where inbox_id = ${cursor}`.execute(tx);
          return true;
        });
        if (!done) break;
        processed += 1;
      } catch (err) {
        failed += 1;
        // Failed before any row was taken (no connection, the query itself): there is no row to
        // skip, so trying again now would fail the same way, without end. Stop; the next tick tries.
        const taken = cursor !== before;
        this.log.error(
          { err, inboxId: cursor },
          'applying one completion confirmation failed; it stays pending',
        );
        if (!taken) break;
      }
    }
    return { processed, failed };
  }
}
