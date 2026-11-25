import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import type { Tx } from '../../common/db/db';
import {
  findReviewByRequestNoLocked,
  loadInstruction,
  readPolicy,
  sameInstruction,
  subjectIsOpen,
  type ReviewByRequestNo,
} from '../risk-core/risk-review.repository';

/** What happened to one answer from the risk party (`risk.dict_inbox_result`). */
export type DecisionResult =
  | 'APPLIED'
  | 'UNKNOWN_REQUEST'
  | 'MISMATCH'
  | 'CONFLICT'
  | 'IGNORED_TERMINAL'
  | 'IGNORED_AFTER_LOCAL'
  | 'CHANNEL_DISABLED';

/** One row of `risk.review_decision_inbox`, as the risk party wrote it. */
export interface DecisionInboxRow {
  readonly inboxId: number;
  readonly requestNo: string;
  readonly decision: 'APPROVED' | 'REJECTED';
  readonly reason: string | null;
  readonly vendorRef: string | null;
  readonly payloadHash: string;
}

export interface DecisionOutcome {
  readonly result: DecisionResult;
  readonly reviewId: string | null;
}

/** PostgreSQL's unique_violation. */
const UNIQUE_VIOLATION = '23505';

/**
 * Turns one answer from the risk party into a decision on a review, or into a recorded refusal.
 *
 * This is the only place that decides: the risk party writes an inbox row and nothing else, so
 * every rule lives here. It never throws for a bad answer (unknown request, wrong hash, a
 * contradiction): each is a `result` the row keeps, and a row that cannot be applied must not
 * be retried for ever. It writes only `risk` tables; moving a deposit follows in `RiskApplyService`.
 */
@Injectable()
export class RiskDecisionApplier {
  async apply(tx: Tx, row: DecisionInboxRow): Promise<DecisionOutcome> {
    const review = await findReviewByRequestNoLocked(tx, row.requestNo);
    const reviewId = review?.reviewId ?? null;

    if (!(await readPolicy(tx)).enabled) return { result: 'CHANNEL_DISABLED', reviewId };
    if (!review) return { result: 'UNKNOWN_REQUEST', reviewId };
    // What it reviewed must be what we sent, and an approval must say who approved.
    if (review.payloadHash !== row.payloadHash) return { result: 'MISMATCH', reviewId };
    if (row.decision === 'APPROVED' && !row.vendorRef?.trim())
      return { result: 'MISMATCH', reviewId };

    // Released locally already: the risk party's answer is no longer accepted, whatever it says.
    if (review.status === 'APPROVED' && review.decisionSource === 'LOCAL_APPROVAL') {
      return { result: 'IGNORED_AFTER_LOCAL', reviewId };
    }

    switch (review.status) {
      case 'SUPERSEDED':
        return { result: 'IGNORED_TERMINAL', reviewId };
      case 'APPROVED':
      case 'REJECTED':
        // The same answer again changes nothing; the opposite one is a contradiction, not a correction.
        return {
          result: review.status === row.decision ? 'IGNORED_TERMINAL' : 'CONFLICT',
          reviewId,
        };
      case 'SENT':
        if (!(await subjectIsOpen(tx, review.subject)))
          return { result: 'IGNORED_TERMINAL', reviewId };
        return this.decide(tx, review, row);
      case 'TIMEOUT': {
        // A late answer counts only while the item is still waiting and still the same instruction.
        if (!(await subjectIsOpen(tx, review.subject)))
          return { result: 'IGNORED_TERMINAL', reviewId };
        const live = await loadInstruction(tx, review.subject);
        if (!live || !sameInstruction(review, live.instruction)) {
          return { result: 'IGNORED_TERMINAL', reviewId };
        }
        return this.decide(tx, review, row);
      }
    }
  }

  /**
   * Writes the decision. Inside a savepoint, because the "one live review per item" index can
   * still refuse it in a race, and a refusal must become a recorded CONFLICT rather than abort the
   * transaction that also records the inbox row.
   */
  private async decide(
    tx: Tx,
    review: ReviewByRequestNo,
    row: DecisionInboxRow,
  ): Promise<DecisionOutcome> {
    await sql`savepoint risk_decide`.execute(tx);
    try {
      await sql`
        update risk.risk_review
           set status = ${row.decision}, decided_at = now(), decision_source = 'VENDOR',
               vendor_ref = ${row.vendorRef}, decision_reason = ${row.reason}
         where review_id = ${review.reviewId}::uuid and status in ('SENT', 'TIMEOUT')`.execute(tx);
      await sql`release savepoint risk_decide`.execute(tx);
      return { result: 'APPLIED', reviewId: review.reviewId };
    } catch (err) {
      if ((err as { code?: string }).code !== UNIQUE_VIOLATION) throw err;
      await sql`rollback to savepoint risk_decide`.execute(tx);
      return { result: 'CONFLICT', reviewId: review.reviewId };
    }
  }
}
