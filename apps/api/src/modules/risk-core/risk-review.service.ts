import { Injectable } from '@nestjs/common';
import { uuidv7 } from 'uuidv7';
import { SYSTEM_USER_ID, type Tx } from '../../common/db/db';
import { ApiError } from '../../common/db/pg-errors';
import { instructionHash } from './risk-hash';
import {
  approveLocally,
  insertReview,
  listReviewsLocked,
  loadInstruction,
  readPolicy,
  sameInstruction,
  supersede,
  type ReviewSubject,
} from './risk-review.repository';

export interface OpenOptions {
  /** An operator's explicit re-review of an instruction the risk party rejected or let time out. */
  readonly resubmit?: { readonly note: string; readonly userId: string };
}

export interface OpenResult {
  /** Null when there is nothing to review yet (no customer, or no complete RooRooEx ledger). */
  readonly reviewId: string | null;
  readonly requestNo: string | null;
  /** True when a new review row was written. */
  readonly opened: boolean;
}

/**
 * Opens reviews and releases them locally. Stateless: everything it needs is passed in the
 * caller's transaction, so a review is written in the same commit as the thing it guards.
 */
@Injectable()
export class RiskReviewService {
  /**
   * Makes sure the subject has a review for its CURRENT instruction. Every caller that puts a
   * deposit back in front of crediting (the match engine, re-match, retry) or enters a withdrawal
   * calls this, and gets the three rules without writing them again:
   *
   *  1. A review of the same instruction that is already SENT or APPROVED is kept. One that was
   *     REJECTED or TIMED OUT is NOT reopened by an automatic caller — only an operator's explicit
   *     re-review (`resubmit`) sends it again. Otherwise a rejected item would re-enter review by
   *     itself, and the rejection would mean nothing.
   *  2. Reviews of a different instruction (SENT, APPROVED or TIMEOUT) are superseded: what they
   *     approved is no longer what would be executed.
   *  3. Older reviews are superseded before the new one is written, so "one live review per item"
   *     can never be violated. A re-review supersedes the old TIMEOUT one (a late answer to it
   *     must not come back to life); a REJECTED one is kept as evidence.
   */
  async open(tx: Tx, subject: ReviewSubject, opts: OpenOptions = {}): Promise<OpenResult> {
    const loaded = await loadInstruction(tx, subject);
    if (!loaded) return { reviewId: null, requestNo: null, opened: false };

    const reviews = await listReviewsLocked(tx, subject);
    const same = reviews.find(
      (r) => r.status !== 'SUPERSEDED' && sameInstruction(r, loaded.instruction),
    );

    if (same && !opts.resubmit) {
      return { reviewId: same.reviewId, requestNo: same.requestNo, opened: false };
    }
    if (same && opts.resubmit && (same.status === 'SENT' || same.status === 'APPROVED')) {
      // Nothing to send again: the review is still live.
      return { reviewId: same.reviewId, requestNo: same.requestNo, opened: false };
    }

    const policy = await readPolicy(tx);
    if (opts.resubmit && !policy.reReviewEnabled) {
      throw new ApiError(
        409,
        'RE_REVIEW_DISABLED',
        'Re-review is switched off in the risk settings.',
      );
    }

    const toSupersede = reviews
      .filter((r) => r.status === 'SENT' || r.status === 'APPROVED' || r.status === 'TIMEOUT')
      .map((r) => r.reviewId);
    await supersede(tx, toSupersede);

    const reviewId = uuidv7();
    const requestNo = uuidv7();
    const payload: Record<string, unknown> = {
      requestNo,
      subject: { type: loaded.instruction.subjectType, id: loaded.instruction.subjectId },
      instruction: {
        direction: loaded.instruction.direction,
        currency: loaded.instruction.currency,
        amount: loaded.instruction.amount,
        externalTransactionId: loaded.instruction.externalTransactionId,
        customerId: loaded.instruction.customerId,
        ledger: {
          provider: loaded.instruction.ledgerProvider,
          cptyOrg: loaded.instruction.ledgerCptyOrg,
          cptyAccount: loaded.instruction.ledgerCptyAccount,
        },
      },
      details: loaded.extras,
      ...(opts.resubmit && same
        ? { resubmission_of: same.requestNo, resubmission_note: opts.resubmit.note }
        : {}),
    };
    await insertReview(tx, {
      reviewId,
      requestNo,
      subject,
      instruction: loaded.instruction,
      payload,
      payloadHash: instructionHash(loaded.instruction),
      previousReviewId: opts.resubmit && same ? same.reviewId : null,
      timeoutMinutes:
        subject.kind === 'DEPOSIT' ? policy.timeoutMinutesDeposit : policy.timeoutMinutesWithdrawal,
      createdBy: opts.resubmit?.userId ?? SYSTEM_USER_ID,
    });
    return { reviewId, requestNo, opened: true };
  }

  /**
   * Records a local release. Must run in the transaction in which a second person approved the
   * RISK_OVERRIDE request: the database refuses it otherwise, whoever calls it.
   */
  async decideLocal(
    tx: Tx,
    input: { reviewId: string; approvalRequestId: string; reason: string },
  ): Promise<void> {
    const done = await approveLocally(tx, input);
    if (!done) {
      throw new ApiError(
        409,
        'REVIEW_NOT_TIMED_OUT',
        'This review is no longer waiting after a timeout, so it cannot be released locally.',
      );
    }
  }
}
