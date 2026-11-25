import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { AuditService } from '../../common/audit/audit.service';
import { DATABASE, type Database, type Tx } from '../../common/db/db';
import { ApiError } from '../../common/db/pg-errors';
import { withTx } from '../../common/db/with-tx';
import { ApprovalsService, type Actor } from '../iam/approvals/approvals.service';
import {
  listReviewsLocked,
  loadInstruction,
  readPolicy,
  sameInstruction,
  type ReviewRow,
  type ReviewSubject,
} from '../risk-core/risk-review.repository';
import { RiskReviewService } from '../risk-core/risk-review.service';
import { StatusService } from '../stp/status.service';

/** PostgreSQL's unique_violation. */
const UNIQUE_VIOLATION = '23505';

const subjectOf = (s: ReviewSubject) =>
  s.kind === 'DEPOSIT'
    ? { id: s.txnId, table: 'stp.deposit_transaction' }
    : { id: s.withdrawalId, table: 'stp.withdrawal_transaction' };

/** What the local release needs to know about the review that decides, beyond its instruction. */
interface Deciding {
  readonly row: ReviewRow;
  readonly payloadHash: string;
  readonly all: readonly ReviewRow[];
}

/**
 * What a person can do about an item the risk review stopped: ask for a local release by two
 * people (channel B), or ask the risk party to look again. Neither moves money or touches a
 * deposit's state by itself: the release is recorded on the review, and `RiskApplyService` moves
 * the item; the re-review writes a new review, which the risk party has to answer.
 */
@Injectable()
export class RiskActionsService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly audit: AuditService,
    private readonly risk: RiskReviewService,
    private readonly approvals: ApprovalsService,
    private readonly status: StatusService,
  ) {}

  /**
   * The conditions for a local release (spec §9.1), checked when it is asked for and again when
   * the second person approves, because the world can change in between. Throws
   * OVERRIDE_NOT_ALLOWED saying which condition fails.
   *
   *  0. local release is switched on in the approval settings (the default);
   *  1. the review that decides is TIMEOUT;
   *  2. the instruction has timed out at least `override_min_timeouts` times;
   *  3. the risk party never rejected this instruction;
   *  4. the item is still waiting (deposit WAITING_CONFIRM / RISK_TIMEOUT, withdrawal PENDING) and
   *     is still the instruction that was reviewed.
   *
   * `expected` is the review and hash the first person asked about; the approver must be
   * approving that, not whatever the review has become.
   */
  async assertOverrideEligible(
    tx: Tx,
    subject: ReviewSubject,
    expected?: { readonly reviewId: string; readonly payloadHash: string },
    lock = true,
  ): Promise<ReviewRow> {
    const deny = (why: string): never => {
      throw new ApiError(409, 'OVERRIDE_NOT_ALLOWED', `It cannot be released locally: ${why}.`);
    };
    // The switch on the Access policy page. On ("Always") is the default; off, no local release can
    // be asked for, and one asked for earlier fails when it is approved. It never makes a release
    // easier: with it on, two people are still needed.
    if (!(await this.approvals.isRequired('RISK_OVERRIDE', tx))) {
      return deny('local release is switched off in the approval settings');
    }
    const d = await this.deciding(tx, subject, lock);
    if (!d || d.row.status !== 'TIMEOUT') return deny('the risk review has not timed out');
    if (
      expected &&
      (expected.reviewId !== d.row.reviewId || expected.payloadHash !== d.payloadHash)
    ) {
      return deny('the review is no longer the one that was asked about');
    }
    const live = await loadInstruction(tx, subject);
    if (!live || !sameInstruction(d.row, live.instruction))
      return deny('the item changed after it was reviewed');
    if (d.all.some((r) => r.status === 'REJECTED' && sameInstruction(r, live.instruction))) {
      return deny('the risk party rejected this instruction');
    }
    const policy = await readPolicy(tx);
    const timeouts = await this.timeoutsOf(tx, d.row.reviewId);
    if (timeouts < policy.overrideMinTimeouts) {
      return deny(
        `it has timed out ${timeouts} time(s) and ${policy.overrideMinTimeouts} are needed`,
      );
    }
    if (!(await this.waitingForRisk(tx, subject)))
      return deny('it is not waiting on the risk review');
    return d.row;
  }

  /**
   * Asks for a local release. Always a request for a second person: there is no way to release
   * alone. Returns the approval request, which a different person with RISK_OVERRIDE_APPROVE then
   * approves.
   */
  async requestOverride(
    subject: ReviewSubject,
    reason: string,
    actor: Actor,
  ): Promise<{ approvalRequestId: string }> {
    const text = reason.trim();
    if (!text) throw new ApiError(400, 'REASON_REQUIRED', 'Say why it should be released locally.');
    try {
      return await withTx(this.db, async (tx) => {
        const review = await this.assertOverrideEligible(tx, subject);
        const d = await this.deciding(tx, subject);
        const live = await loadInstruction(tx, subject);
        const customer = live
          ? await sql<{ customer_name: string }>`
              select customer_name from customer.customer
               where customer_id = ${live.instruction.customerId}::uuid`.execute(tx)
          : null;
        const approvalRequestId = await this.approvals.submit(tx, actor, {
          type: 'RISK_OVERRIDE',
          reason: text,
          proposed: {
            review_id: review.reviewId,
            payload_hash: d?.payloadHash ?? '',
            subject: { kind: subject.kind, id: subjectOf(subject).id },
            // What the approver reads: which item, whose, how much, how often it timed out. Not
            // part of what is checked; the review and its hash are.
            transaction_id: live?.instruction.externalTransactionId ?? null,
            customer: customer?.rows[0]?.customer_name ?? null,
            amount: live ? `${live.instruction.amount} ${live.instruction.currency}` : null,
            timed_out_times: String(await this.timeoutsOf(tx, review.reviewId)),
          },
        });
        return { approvalRequestId };
      });
    } catch (err) {
      if ((err as { code?: string }).code === UNIQUE_VIOLATION) {
        throw new ApiError(
          409,
          'OVERRIDE_ALREADY_REQUESTED',
          'A local release of this review is already waiting for approval.',
        );
      }
      throw err;
    }
  }

  /**
   * Sends a rejected or timed-out item back to the risk party, for the same instruction (a changed
   * one is a different item and is reviewed as such). A deposit goes back to PROCESSING to wait for
   * the new answer; a withdrawal has stayed PENDING and just gets a new review.
   */
  async reReview(subject: ReviewSubject, note: string, actor: Actor): Promise<void> {
    const text = note.trim();
    if (!text) throw new ApiError(400, 'REASON_REQUIRED', 'Say why it should be reviewed again.');
    await withTx(this.db, async (tx) => {
      const d = await this.assertReReviewAllowed(tx, subject);
      if (subject.kind === 'DEPOSIT') {
        await this.status.transition(tx, {
          txnId: subject.txnId,
          from: 'WAITING_CONFIRM',
          to: 'PROCESSING',
          note: `Re-review requested: ${text}`,
          actor,
        });
      }
      const opened = await this.risk.open(tx, subject, {
        resubmit: { note: text, userId: actor.userId },
      });
      if (!opened.opened) {
        throw new ApiError(
          409,
          'RE_REVIEW_NOT_ALLOWED',
          'There is already a live review for this item.',
        );
      }
      const target = subjectOf(subject);
      await this.audit.record(tx, {
        actor,
        eventType: 'RISK_RE_REVIEW_REQUESTED',
        objectTable: target.table,
        objectId: target.id,
        detail: { previousReviewId: d.row.reviewId, requestNo: opened.requestNo, note: text },
      });
    });
  }

  /**
   * The conditions for a re-review: the setting is on, the review that decides was rejected or
   * timed out, the instruction is the one that was reviewed, and the item is still stopped on it
   * (a deposit in WAITING_CONFIRM under a risk reason, a withdrawal still PENDING).
   */
  async assertReReviewAllowed(tx: Tx, subject: ReviewSubject, lock = true): Promise<Deciding> {
    const policy = await readPolicy(tx);
    if (!policy.reReviewEnabled) {
      throw new ApiError(
        409,
        'RE_REVIEW_DISABLED',
        'Re-review is switched off in the risk settings.',
      );
    }
    const d = await this.deciding(tx, subject, lock);
    if (!d || (d.row.status !== 'REJECTED' && d.row.status !== 'TIMEOUT')) {
      throw new ApiError(
        409,
        'RE_REVIEW_NOT_ALLOWED',
        'Only an item the risk review rejected or timed out can be reviewed again.',
      );
    }
    const live = await loadInstruction(tx, subject);
    if (!live || !sameInstruction(d.row, live.instruction)) {
      throw new ApiError(
        409,
        'INSTRUCTION_CHANGED',
        'The item changed after it was reviewed, so this is a new item, not a re-review.',
      );
    }
    if (subject.kind === 'DEPOSIT') {
      const dep = await sql<{ status: string; wc_reason: string | null }>`
        select status, wc_reason from stp.deposit_transaction
         where txn_id = ${subject.txnId}::uuid ${lock ? sql`for update` : sql``}`.execute(tx);
      const reason = dep.rows[0]?.wc_reason;
      if (
        dep.rows[0]?.status !== 'WAITING_CONFIRM' ||
        (reason !== 'RISK_REJECTED' && reason !== 'RISK_TIMEOUT')
      ) {
        throw new ApiError(
          409,
          'RE_REVIEW_NOT_ALLOWED',
          'This deposit is not waiting on a risk decision.',
        );
      }
    } else if (!(await this.waitingForRisk(tx, subject))) {
      throw new ApiError(409, 'RE_REVIEW_NOT_ALLOWED', 'This withdrawal is not pending.');
    }
    return d;
  }

  /**
   * What can be done about an item right now, for a screen deciding which buttons to show. Whether
   * the person holds the permission is for the caller to add; this is only about the item.
   */
  async availableActions(
    subject: ReviewSubject,
  ): Promise<{ reReview: boolean; requestOverride: boolean; cancelWithdrawal: boolean }> {
    return withTx(this.db, async (tx) => {
      const can = async (check: () => Promise<unknown>): Promise<boolean> => {
        try {
          await check();
          return true;
        } catch (err) {
          if (err instanceof ApiError) return false;
          throw err;
        }
      };
      // Plain reads: this answers a GET that a screen repeats on every focus, so it must not hold
      // the rows the match engine, crediting and the operators' actions are waiting for.
      const reReview = await can(() => this.assertReReviewAllowed(tx, subject, false));
      const requestOverride = await can(() =>
        this.assertOverrideEligible(tx, subject, undefined, false),
      );
      let cancelWithdrawal = false;
      if (subject.kind === 'WITHDRAWAL') {
        const d = await this.deciding(tx, subject, false);
        cancelWithdrawal =
          (d?.row.status === 'REJECTED' || d?.row.status === 'TIMEOUT') &&
          (await this.waitingForRisk(tx, subject));
      }
      return { reReview, requestOverride, cancelWithdrawal };
    });
  }

  /** The newest review that is not superseded, with the rest for the rejected-before check. */
  private async deciding(tx: Tx, subject: ReviewSubject, lock = true): Promise<Deciding | null> {
    const all = await listReviewsLocked(tx, subject, lock);
    const row = all.find((r) => r.status !== 'SUPERSEDED');
    if (!row) return null;
    const { rows } = await sql<{ payload_hash: string }>`
      select payload_hash from risk.risk_review where review_id = ${row.reviewId}::uuid`.execute(
      tx,
    );
    return { row, payloadHash: rows[0]?.payload_hash ?? '', all };
  }

  /**
   * How many times this instruction has timed out: the review itself, plus the earlier ones it was
   * sent back to replace (a re-review supersedes the timed-out review it follows).
   */
  private async timeoutsOf(tx: Tx, reviewId: string): Promise<number> {
    const { rows } = await sql<{ n: string }>`
      with recursive chain as (
        select review_id, previous_review_id, status from risk.risk_review where review_id = ${reviewId}::uuid
        union all
        select r.review_id, r.previous_review_id, r.status
          from risk.risk_review r join chain c on r.review_id = c.previous_review_id)
      select count(*) filter (where status in ('TIMEOUT', 'SUPERSEDED')) as n from chain`.execute(
      tx,
    );
    return Number(rows[0]?.n ?? 0);
  }

  private async waitingForRisk(tx: Tx, subject: ReviewSubject): Promise<boolean> {
    if (subject.kind === 'DEPOSIT') {
      const { rows } = await sql<{ status: string; wc_reason: string | null }>`
        select status, wc_reason from stp.deposit_transaction where txn_id = ${subject.txnId}::uuid`.execute(
        tx,
      );
      return rows[0]?.status === 'WAITING_CONFIRM' && rows[0]?.wc_reason === 'RISK_TIMEOUT';
    }
    const { rows } = await sql<{ status: string }>`
      select status from stp.withdrawal_transaction where withdrawal_id = ${subject.withdrawalId}::uuid`.execute(
      tx,
    );
    return rows[0]?.status === 'PENDING';
  }
}
