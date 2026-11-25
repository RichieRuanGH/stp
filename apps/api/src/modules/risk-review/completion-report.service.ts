import { Inject, Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { sql } from 'kysely';
import { uuidv7 } from 'uuidv7';
import { AuditService } from '../../common/audit/audit.service';
import { DATABASE, SYSTEM_USER_ID, type Database, type Tx } from '../../common/db/db';
import { withTx } from '../../common/db/with-tx';
import { APP_CONFIG, type AppConfig } from '../../config/app-config';
import { canonicalAmount, completionHash, type CompletionFacts } from '../risk-core/risk-hash';
import { readPolicy } from '../risk-core/risk-review.repository';

export type AckResult =
  'APPLIED' | 'UNKNOWN_REQUEST' | 'MISMATCH' | 'IGNORED_ALREADY_ACKED' | 'CHANNEL_DISABLED';

/** One row of `risk.completion_ack_inbox`, as the risk party wrote it. */
export interface AckInboxRow {
  readonly inboxId: number;
  readonly requestNo: string;
  readonly ack: 'CONFIRMED' | 'DISCREPANCY';
  readonly reason: string | null;
  readonly reportHash: string;
}

export interface AckOutcome {
  readonly result: AckResult;
  readonly reportId: string | null;
}

/** What the scan found that still needs a report. */
interface Candidate {
  readonly kind: 'DEPOSIT' | 'WITHDRAWAL';
  readonly subjectId: string;
}

/**
 * Reports every completed credit and debit to the risk party, and takes its confirmation.
 *
 * A report is a notification, not a gate: by the time it exists the money has moved and the item is
 * final. A confirmation, a discrepancy or silence changes nothing about the item; a discrepancy
 * raises an audit event and a flag a person can see, and silence is only ever shown as "overdue".
 *
 * Found by a scan, not written by each path that completes an item: a deposit reaches DONE through
 * crediting, the event lookup, or an operator's confirmation, and a withdrawal through the sender,
 * the sweep, or an operator's closing it. One scan cannot miss a path someone adds later. A unique
 * index per item makes running it twice harmless.
 */
@Injectable()
export class CompletionReportService {
  private readonly log = new Logger(CompletionReportService.name);
  private running = false;

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly audit: AuditService,
    @Inject(APP_CONFIG) private readonly config?: AppConfig,
  ) {}

  @Cron('15,45 * * * * *', { name: 'risk-completion' })
  async run(): Promise<void> {
    if (!this.config?.riskJobsEnabled || this.running) return;
    this.running = true;
    try {
      const n = await this.runOnce();
      if (n > 0) this.log.log({ reports: n }, 'completion reports written');
    } catch (err) {
      this.log.error({ err }, 'writing completion reports failed');
    } finally {
      this.running = false;
    }
  }

  /** Writes the reports that are missing. Returns how many it wrote. */
  async runOnce(): Promise<number> {
    const { rows } = await sql<{ kind: 'DEPOSIT' | 'WITHDRAWAL'; subject_id: string }>`
      (select 'DEPOSIT' as kind, d.txn_id::text as subject_id
         from stp.deposit_transaction d
         join risk.risk_review r on r.deposit_txn_id = d.txn_id and r.status = 'APPROVED'
        where d.status = 'DONE'
          and not exists (select 1 from risk.completion_report c where c.deposit_txn_id = d.txn_id)
        limit 100)
      union all
      (select 'WITHDRAWAL', w.withdrawal_id::text
         from stp.withdrawal_transaction w
         join risk.risk_review r on r.withdrawal_id = w.withdrawal_id and r.status = 'APPROVED'
        where w.status = 'DONE'
          and not exists (select 1 from risk.completion_report c where c.withdrawal_id = w.withdrawal_id)
        limit 100)`.execute(this.db);
    let written = 0;
    for (const r of rows) {
      const candidate: Candidate = { kind: r.kind, subjectId: r.subject_id };
      try {
        if (await withTx(this.db, (tx) => this.writeOne(tx, candidate))) written += 1;
      } catch (err) {
        this.log.error({ err, candidate }, 'writing one completion report failed');
      }
    }
    return written;
  }

  private async writeOne(tx: Tx, c: Candidate): Promise<boolean> {
    const facts =
      c.kind === 'DEPOSIT'
        ? await this.depositFacts(tx, c.subjectId)
        : await this.withdrawalFacts(tx, c.subjectId);
    if (!facts) return false;
    const reportId = uuidv7();
    const hash = completionHash(facts.facts);
    const payload = {
      requestNo: facts.facts.requestNo,
      subject: { type: facts.facts.subjectType, id: facts.facts.subjectId },
      direction: facts.facts.direction,
      currency: facts.facts.currency,
      amount: canonicalAmount(facts.facts.amount),
      externalTransactionId: facts.facts.externalTransactionId,
      rooRooTransactionId: facts.facts.rooRooTransactionId,
      confirmSource: facts.confirmSource,
      completedAt: facts.completedAt.toISOString(),
      ledger: {
        provider: facts.facts.ledgerProvider,
        cptyOrg: facts.facts.ledgerCptyOrg,
        cptyAccount: facts.facts.ledgerCptyAccount,
      },
    };
    const res = await sql`
      insert into risk.completion_report
        (report_id, review_id, request_no, deposit_txn_id, withdrawal_id, direction, customer_id,
         ledger_provider, ledger_cpty_org, ledger_cpty_account, currency, amount, external_transaction_id,
         rooroo_transaction_id, confirm_source, completed_at, report_payload, report_hash)
      values (${reportId}::uuid, ${facts.reviewId}::uuid, ${facts.facts.requestNo},
              ${c.kind === 'DEPOSIT' ? c.subjectId : null}::uuid, ${c.kind === 'WITHDRAWAL' ? c.subjectId : null}::uuid,
              ${facts.facts.direction}, ${facts.customerId}::uuid, ${facts.facts.ledgerProvider},
              ${facts.facts.ledgerCptyOrg}, ${facts.facts.ledgerCptyAccount}, ${facts.facts.currency},
              ${facts.facts.amount}::numeric, ${facts.facts.externalTransactionId},
              ${facts.facts.rooRooTransactionId}, ${facts.confirmSource}, ${facts.completedAt},
              ${JSON.stringify(payload)}::jsonb, ${hash})
      on conflict do nothing`.execute(tx);
    return (res.numAffectedRows ?? 0n) > 0n;
  }

  private async depositFacts(tx: Tx, txnId: string) {
    const { rows } = await sql<{
      txn_id: string;
      review_id: string;
      request_no: string;
      customer_id: string;
      provider_txn_id: string;
      currency: string;
      amount: string;
      ledger_provider: string;
      ledger_cpty_org: string;
      ledger_cpty_account: string;
      rooroo_deposit_id: string | null;
      source: string | null;
      completed_at: Date | null;
    }>`
      select d.txn_id, r.review_id, r.request_no, d.customer_id, d.provider_txn_id, d.currency,
             d.amount::text as amount, c.ledger_provider, c.ledger_cpty_org, c.ledger_cpty_account,
             rr.rooroo_deposit_id, rr.source,
             (select max(h.changed_at) from stp.status_history h
               where h.txn_id = d.txn_id and h.to_status = 'DONE') as completed_at
        from stp.deposit_transaction d
        join customer.customer c on c.customer_id = d.customer_id
        join risk.risk_review r on r.deposit_txn_id = d.txn_id and r.status = 'APPROVED'
        left join stp.deposit_match m on m.txn_id = d.txn_id and m.match_status = 'MATCHED'
        left join stp.rooroo_record rr on rr.rooroo_record_id = m.rooroo_record_id
       where d.txn_id = ${txnId}::uuid and d.status = 'DONE'`.execute(tx);
    const r = rows[0];
    if (!r || !r.completed_at) return null;
    const facts: CompletionFacts = {
      direction: 'CREDIT',
      subjectType: 'DEPOSIT',
      subjectId: r.txn_id,
      requestNo: r.request_no,
      externalTransactionId: r.provider_txn_id,
      rooRooTransactionId: r.rooroo_deposit_id,
      currency: r.currency,
      amount: canonicalAmount(r.amount),
      ledgerProvider: r.ledger_provider,
      ledgerCptyOrg: r.ledger_cpty_org,
      ledgerCptyAccount: r.ledger_cpty_account,
    };
    return {
      facts,
      reviewId: r.review_id,
      customerId: r.customer_id,
      confirmSource: r.source ?? 'UNKNOWN',
      completedAt: r.completed_at,
    };
  }

  private async withdrawalFacts(tx: Tx, withdrawalId: string) {
    const { rows } = await sql<{
      withdrawal_id: string;
      review_id: string;
      request_no: string;
      customer_id: string;
      external_transaction_id: string;
      currency: string;
      amount: string;
      ledger_provider: string;
      ledger_cpty_org: string;
      ledger_cpty_account: string;
      rooroo_transaction_id: string | null;
      resolved_by: string | null;
      via_events: boolean;
      completed_at: Date | null;
    }>`
      select w.withdrawal_id, r.review_id, r.request_no, w.customer_id, w.external_transaction_id,
             w.currency, w.amount::text as amount, w.ledger_provider, w.ledger_cpty_org,
             w.ledger_cpty_account, w.rooroo_transaction_id, w.resolved_by,
             exists (select 1 from audit.event_log e
                      where e.object_id = w.withdrawal_id::text and e.event_type = 'WITHDRAWAL_DONE'
                        and e.detail ->> 'via' = 'EVENT_QUERY') as via_events,
             (select max(h.changed_at) from stp.withdrawal_status_history h
               where h.withdrawal_id = w.withdrawal_id and h.to_status = 'DONE') as completed_at
        from stp.withdrawal_transaction w
        join risk.risk_review r on r.withdrawal_id = w.withdrawal_id and r.status = 'APPROVED'
       where w.withdrawal_id = ${withdrawalId}::uuid and w.status = 'DONE'`.execute(tx);
    const r = rows[0];
    if (!r) return null;
    const facts: CompletionFacts = {
      direction: 'DEBIT',
      subjectType: 'WITHDRAWAL',
      subjectId: r.withdrawal_id,
      requestNo: r.request_no,
      externalTransactionId: r.external_transaction_id,
      rooRooTransactionId: r.rooroo_transaction_id,
      currency: r.currency,
      amount: canonicalAmount(r.amount),
      ledgerProvider: r.ledger_provider,
      ledgerCptyOrg: r.ledger_cpty_org,
      ledgerCptyAccount: r.ledger_cpty_account,
    };
    return {
      facts,
      reviewId: r.review_id,
      customerId: r.customer_id,
      confirmSource: r.resolved_by
        ? 'MANUAL_RESOLVED'
        : r.via_events
          ? 'EVENT_QUERY'
          : 'TRANSFER_RESPONSE',
      // A manual closing with no history row would have no time; fall back to the order's own.
      completedAt: r.completed_at ?? new Date(),
    };
  }

  /** Applies the risk party's answer to a report. Never throws for a bad answer. */
  async applyAck(tx: Tx, row: AckInboxRow): Promise<AckOutcome> {
    const found = await sql<{ report_id: string; report_hash: string; ack_state: string }>`
      select report_id, report_hash, ack_state from risk.completion_report
       where request_no = ${row.requestNo} for update`.execute(tx);
    const report = found.rows[0];
    const reportId = report?.report_id ?? null;

    if (!(await readPolicy(tx)).enabled) return { result: 'CHANNEL_DISABLED', reportId };
    if (!report) return { result: 'UNKNOWN_REQUEST', reportId };
    if (report.report_hash !== row.reportHash) return { result: 'MISMATCH', reportId };
    if (report.ack_state !== 'PENDING') return { result: 'IGNORED_ALREADY_ACKED', reportId };

    await sql`
      update risk.completion_report
         set ack_state = ${row.ack}, acked_at = now(), ack_note = ${row.reason}
       where report_id = ${report.report_id}::uuid`.execute(tx);
    if (row.ack === 'DISCREPANCY') {
      await this.audit.record(tx, {
        actor: { userId: SYSTEM_USER_ID, requestId: `risk-ack-${row.inboxId}` },
        eventType: 'RISK_ACK_DISCREPANCY',
        objectTable: 'risk.completion_report',
        objectId: report.report_id,
        detail: { requestNo: row.requestNo, reason: row.reason },
      });
    }
    return { result: 'APPLIED', reportId };
  }
}
