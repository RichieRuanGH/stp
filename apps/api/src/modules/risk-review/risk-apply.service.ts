import { Inject, Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { sql } from 'kysely';
import { uuidv7 } from 'uuidv7';
import { AuditService, type AuditActor } from '../../common/audit/audit.service';
import { DATABASE, SYSTEM_USER_ID, type Database, type Tx } from '../../common/db/db';
import { withTx } from '../../common/db/with-tx';
import { APP_CONFIG, type AppConfig } from '../../config/app-config';
import {
  listReviewsLocked,
  loadInstruction,
  sameInstruction,
  type ReviewSubject,
} from '../risk-core/risk-review.repository';
import { RiskReviewService } from '../risk-core/risk-review.service';
import { DepositProcessor } from '../stp/deposit-processor';
import { StatusService } from '../stp/status.service';
import { WithdrawalProcessor } from '../withdrawals/withdrawal-processor';

export interface RiskApplySummary {
  /** Reviews opened for matched deposits or pending withdrawals that had none. */
  readonly ensured: number;
  /** Deposits moved because of a decision. */
  readonly applied: number;
  /** Items asked to be credited or debited now. */
  readonly kicked: number;
}

/** The newest review of the deposit that is not SUPERSEDED: the one that decides. */
const DECIDING_DEPOSIT_REVIEW = sql`
  join lateral (
    select r.* from risk.risk_review r
     where r.deposit_txn_id = d.txn_id and r.status <> 'SUPERSEDED'
     order by r.created_at desc, r.review_id desc limit 1) r on true`;

/**
 * The one place a risk decision changes `stp`. Everything else in the risk review writes only the
 * `risk` schema; this step reads it and moves deposits through the state machine, and asks for
 * crediting or debiting once an approval is there. It also heals: it opens a review for anything
 * that should have one and does not.
 *
 * Idempotent by what it looks at, not by a mark: it acts only on the item states listed below, and
 * after acting the item no longer is in one, so a second run finds nothing.
 *
 *  - PROCESSING deposit, deciding review REJECTED or TIMEOUT -> WAITING_CONFIRM (RISK_REJECTED / RISK_TIMEOUT)
 *  - WAITING_CONFIRM / RISK_TIMEOUT deposit, deciding review APPROVED (a late answer, or a local
 *    release) and the instruction unchanged -> PROCESSING
 *  - PROCESSING deposit or PENDING withdrawal, deciding review APPROVED -> ask for crediting / debiting
 *  - a withdrawal is never moved by a rejection or a timeout: it stays PENDING and its reservation
 *    holds, until a person re-reviews, releases or cancels it.
 */
@Injectable()
export class RiskApplyService {
  private readonly log = new Logger(RiskApplyService.name);
  private running = false;

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly status: StatusService,
    private readonly audit: AuditService,
    private readonly risk: RiskReviewService,
    private readonly depositProcessor: DepositProcessor,
    private readonly withdrawalProcessor: WithdrawalProcessor,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  @Cron('30 * * * * *', { name: 'risk-apply' })
  async run(): Promise<void> {
    await this.guarded();
  }

  /** Runs soon, without making the caller wait. Off where the jobs are off. */
  kick(): void {
    void this.guarded();
  }

  private async guarded(): Promise<void> {
    if (!this.config.riskJobsEnabled || this.running) return;
    this.running = true;
    try {
      const s = await this.runOnce();
      if (s.ensured + s.applied > 0) this.log.log({ ...s }, 'risk decisions applied');
    } catch (err) {
      this.log.error({ err }, 'applying risk decisions failed');
    } finally {
      this.running = false;
    }
  }

  async runOnce(): Promise<RiskApplySummary> {
    const ensured = await this.ensureReviews();
    const applied = await this.applyToDeposits();
    const kicked = await this.kickApproved();
    return { ensured, applied, kicked };
  }

  /** Opens the review that a matched deposit or pending withdrawal should already have. */
  private async ensureReviews(): Promise<number> {
    const deposits = await sql<{ txn_id: string }>`
      select d.txn_id from stp.deposit_transaction d
        join customer.customer c on c.customer_id = d.customer_id
       where d.status = 'PROCESSING'
         and c.ledger_provider is not null and c.ledger_cpty_org is not null
         and c.ledger_cpty_account is not null
         and not exists (
           select 1 from risk.risk_review r
            where r.deposit_txn_id = d.txn_id and r.status <> 'SUPERSEDED'
              and r.direction = 'CREDIT' and r.customer_id = d.customer_id
              and r.currency = d.currency and r.amount = d.amount
              and r.external_transaction_id = d.provider_txn_id
              and r.ledger_provider = c.ledger_provider and r.ledger_cpty_org = c.ledger_cpty_org
              and r.ledger_cpty_account = c.ledger_cpty_account)
       limit 100`.execute(this.db);
    const withdrawals = await sql<{ withdrawal_id: string }>`
      select w.withdrawal_id from stp.withdrawal_transaction w
       where w.status = 'PENDING'
         and not exists (
           select 1 from risk.risk_review r
            where r.withdrawal_id = w.withdrawal_id and r.status <> 'SUPERSEDED'
              and r.direction = 'DEBIT' and r.customer_id = w.customer_id
              and r.currency = w.currency and r.amount = w.amount
              and r.external_transaction_id = w.external_transaction_id
              and r.ledger_provider = w.ledger_provider and r.ledger_cpty_org = w.ledger_cpty_org
              and r.ledger_cpty_account = w.ledger_cpty_account)
       limit 100`.execute(this.db);
    const subjects: ReviewSubject[] = [
      ...deposits.rows.map((r) => ({ kind: 'DEPOSIT' as const, txnId: r.txn_id })),
      ...withdrawals.rows.map((r) => ({
        kind: 'WITHDRAWAL' as const,
        withdrawalId: r.withdrawal_id,
      })),
    ];
    let opened = 0;
    for (const subject of subjects) {
      try {
        // `open` itself refuses to reopen what was rejected or timed out; those are not found above anyway.
        const r = await withTx(this.db, (tx) => this.risk.open(tx, subject));
        if (r.opened) opened += 1;
      } catch (err) {
        this.log.error({ err, subject }, 'opening a missing risk review failed');
      }
    }
    return opened;
  }

  private async applyToDeposits(): Promise<number> {
    const { rows } = await sql<{
      txn_id: string;
      status: string;
      review_id: string;
      review_status: string;
    }>`
      select d.txn_id, d.status, r.review_id, r.status as review_status
        from stp.deposit_transaction d ${DECIDING_DEPOSIT_REVIEW}
       where (d.status = 'PROCESSING' and r.status in ('REJECTED', 'TIMEOUT'))
          or (d.status = 'WAITING_CONFIRM' and d.wc_reason = 'RISK_TIMEOUT' and r.status = 'APPROVED')
       limit 100`.execute(this.db);
    let applied = 0;
    for (const r of rows) {
      try {
        if (await withTx(this.db, (tx) => this.applyOne(tx, r))) applied += 1;
      } catch (err) {
        this.log.error({ err, txnId: r.txn_id }, 'applying a risk decision to a deposit failed');
      }
    }
    return applied;
  }

  private async applyOne(
    tx: Tx,
    r: { txn_id: string; status: string; review_id: string; review_status: string },
  ): Promise<boolean> {
    const actor: AuditActor = { userId: SYSTEM_USER_ID, requestId: `risk-apply-${uuidv7()}` };
    const subject: ReviewSubject = { kind: 'DEPOSIT', txnId: r.txn_id };
    const review = (await listReviewsLocked(tx, subject)).find((x) => x.reviewId === r.review_id);
    if (!review || review.status !== r.review_status) return false;

    const detail = await sql<{ decision_reason: string | null; decision_source: string | null }>`
      select decision_reason, decision_source from risk.risk_review where review_id = ${r.review_id}::uuid`.execute(
      tx,
    );
    const reason = detail.rows[0]?.decision_reason ?? null;
    const source = detail.rows[0]?.decision_source ?? null;

    if (
      r.status === 'PROCESSING' &&
      (r.review_status === 'REJECTED' || r.review_status === 'TIMEOUT')
    ) {
      const rejected = r.review_status === 'REJECTED';
      await this.status.transition(tx, {
        txnId: r.txn_id,
        from: 'PROCESSING',
        to: 'WAITING_CONFIRM',
        reason: rejected ? 'RISK_REJECTED' : 'RISK_TIMEOUT',
        note: rejected
          ? `Risk review rejected this deposit: ${reason ?? 'no reason given'}`
          : 'Risk review did not answer in time',
        actor,
      });
    } else if (r.status === 'WAITING_CONFIRM' && r.review_status === 'APPROVED') {
      const live = await loadInstruction(tx, subject);
      if (!live || !sameInstruction(review, live.instruction)) return false;
      await this.status.transition(tx, {
        txnId: r.txn_id,
        from: 'WAITING_CONFIRM',
        to: 'PROCESSING',
        note:
          source === 'LOCAL_APPROVAL'
            ? 'Released by a local two-person approval after the risk review timed out'
            : 'Risk review approved after it had timed out',
        actor,
      });
    } else {
      return false;
    }
    await this.audit.record(tx, {
      actor,
      eventType: 'RISK_DECISION_APPLIED',
      objectTable: 'stp.deposit_transaction',
      objectId: r.txn_id,
      detail: { reviewId: r.review_id, reviewStatus: r.review_status, decisionSource: source },
    });
    return true;
  }

  /**
   * Items whose review is approved: ask for crediting or debiting now instead of at the next tick.
   * Newest first, so something that never moves (and so stays in this list) cannot starve the items
   * that just got their approval.
   */
  private async kickApproved(): Promise<number> {
    const deposits = await sql<{ txn_id: string }>`
      select d.txn_id from stp.deposit_transaction d ${DECIDING_DEPOSIT_REVIEW}
       where d.status = 'PROCESSING' and r.status = 'APPROVED' and d.retry_count = 0
       order by d.created_at desc limit 50`.execute(this.db);
    const withdrawals = await sql<{ withdrawal_id: string }>`
      select w.withdrawal_id from stp.withdrawal_transaction w
        join lateral (
          select r.* from risk.risk_review r
           where r.withdrawal_id = w.withdrawal_id and r.status <> 'SUPERSEDED'
           order by r.created_at desc, r.review_id desc limit 1) r on true
       where w.status = 'PENDING' and r.status = 'APPROVED'
       order by w.created_at desc limit 50`.execute(this.db);
    for (const d of deposits.rows) this.depositProcessor.kick(d.txn_id);
    for (const w of withdrawals.rows) this.withdrawalProcessor.kick(w.withdrawal_id);
    return deposits.rows.length + withdrawals.rows.length;
  }
}
