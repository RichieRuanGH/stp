import { Inject, Injectable, Logger } from '@nestjs/common';
import { AuditService } from '../../common/audit/audit.service';
import type { Database } from '../../common/db/db';
import { DATABASE, SYSTEM_USER_ID } from '../../common/db/db';
import { withTx } from '../../common/db/with-tx';
import { decideMatch, WC_REASON_FOR } from './decide-match';
import {
  claimDeposits,
  clearCustomerFromDeposit,
  copyCustomerToDeposit,
  findMatchCandidates,
  recordAttempt,
  renewClaim,
  type ClaimedDeposit,
} from './match-engine.repository';
import { StatusService } from './status.service';
import { RiskReviewService } from '../risk-core/risk-review.service';

/** What one run did. Logged, and recorded as the run's audit event. */
export interface MatchRunSummary {
  readonly runId: string;
  readonly claimed: number;
  /** Deposits taken over from a run that never finished. Above zero means a run died. */
  readonly reclaimed: number;
  readonly matched: number;
  readonly noMatch: number;
  readonly multipleCustomers: number;
  readonly customerSuspended: number;
  /** Deposits that threw. Left in PROCESSING for the lease to bring back. */
  readonly errors: number;
  readonly durationMs: number;
}

export interface MatchRunOptions {
  /** How many deposits one run takes. */
  readonly batchSize?: number;
  /** How long a claim is honoured before another run may take the deposit over. */
  readonly leaseMinutes?: number;
  /** Take only this deposit (if it is waiting to be matched), instead of the oldest batch. */
  readonly onlyTxnId?: string;
}

/**
 * How many deposits one run takes.
 *
 * Small enough that the claiming transaction is short — it holds row locks, and a long one
 * makes an overlapping run wait for the commit rather than skipping past it.
 */
const DEFAULT_BATCH_SIZE = 50;

/**
 * How long a claim is honoured, in minutes.
 *
 * Three times the five-minute schedule, so a slow run is never robbed of deposits it is still
 * working on. The cost of it being too long is that a crashed run's deposits wait longer; the
 * cost of too short is two runs doing the same deposit twice, which is money.
 */
const DEFAULT_LEASE_MINUTES = 15;

/**
 * The match engine: finds the customer a deposit belongs to, through the whitelist.
 *
 * It consumes what the raw layer produces. `stp.deposit_transaction` is the handoff: raw writes
 * rows with status NEW, this reads them, and the only status changes go through
 * `StatusService`. Nothing here writes `raw.*` and nothing in the raw layer writes a status.
 *
 * Transactions are deliberately small and separate:
 *
 *  1. One transaction claims a batch and commits. The commit is what makes the claim visible to
 *     other runs; holding it open for the whole run would block them for minutes.
 *  2. Each deposit is then matched in its own transaction. One deposit's failure cannot roll
 *     back another's work, and a crash loses at most one deposit's processing — which its stale
 *     lease brings back.
 *
 * `runOnce` is also the whole of the engine's public surface, so the scheduler and the
 * admin-triggered run are the same code path.
 */
@Injectable()
export class MatchEngineService {
  private readonly log = new Logger(MatchEngineService.name);

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly status: StatusService,
    private readonly audit: AuditService,
    /** Opens the risk review in the same transaction as the match, so a matched deposit always has one. */
    private readonly risk: RiskReviewService,
  ) {}

  async runOnce(runId: string, options: MatchRunOptions = {}): Promise<MatchRunSummary> {
    const started = Date.now();
    const batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
    const leaseMinutes = options.leaseMinutes ?? DEFAULT_LEASE_MINUTES;

    const claimed = await this.claim(runId, {
      batchSize,
      leaseMinutes,
      ...(options.onlyTxnId ? { onlyTxnId: options.onlyTxnId } : {}),
    });

    const counts = {
      matched: 0,
      noMatch: 0,
      multipleCustomers: 0,
      customerSuspended: 0,
      errors: 0,
    };

    for (const deposit of claimed) {
      try {
        const result = await this.matchOne(runId, deposit.txnId);
        if (result === 'MATCHED') counts.matched += 1;
        else if (result === 'NO_MATCH') counts.noMatch += 1;
        else if (result === 'MULTIPLE_CUSTOMERS') counts.multipleCustomers += 1;
        else counts.customerSuspended += 1;
      } catch (err) {
        /**
         * Never swallowed, never allowed to stop the batch. The deposit's own transaction has
         * rolled back, so there is no half-written attempt claiming an outcome that did not
         * happen; it stays PROCESSING with its lease, and the next run past the lease picks it
         * up. Logged at error because it needs a person to look.
         */
        counts.errors += 1;
        this.log.error({ runId, txnId: deposit.txnId, err }, 'match failed for one deposit');
      }
    }

    const summary: MatchRunSummary = {
      runId,
      claimed: claimed.length,
      reclaimed: claimed.filter((d) => d.previousStatus === 'PROCESSING').length,
      ...counts,
      durationMs: Date.now() - started,
    };

    if (claimed.length > 0) {
      // No event for an empty run. The schedule fires every five minutes whether or not there
      // is work, and twelve "nothing happened" events an hour would bury the real ones.
      await withTx(this.db, (tx) =>
        this.audit.record(tx, {
          actor: { userId: SYSTEM_USER_ID, requestId: runId },
          eventType: 'MATCH_RUN',
          detail: { ...summary },
        }),
      );
      this.log.log({ ...summary }, 'match run finished');
    }

    return summary;
  }

  /**
   * Claims a batch in one short transaction and commits it.
   *
   * A deposit in NEW is moved to PROCESSING through `StatusService`, so the transition is in
   * `stp.status_history` like every other. A deposit taken over from a dead run is already
   * PROCESSING, so its lease is refreshed instead — see `renewClaim`.
   */
  private async claim(
    runId: string,
    opts: { batchSize: number; leaseMinutes: number; onlyTxnId?: string },
  ): Promise<readonly ClaimedDeposit[]> {
    return withTx(this.db, async (tx) => {
      const rows = await claimDeposits(tx, opts);
      const taken: ClaimedDeposit[] = [];

      for (const row of rows) {
        if (row.previousStatus === 'NEW') {
          await this.status.transition(tx, {
            txnId: row.txnId,
            from: 'NEW',
            to: 'PROCESSING',
            actor: { userId: SYSTEM_USER_ID, requestId: runId },
          });
        } else {
          await renewClaim(tx, row.txnId);
        }
        taken.push(row);
      }

      return taken;
    });
  }

  /**
   * Matches one deposit, in its own transaction.
   *
   * The order inside matters: the attempt is recorded before the deposit is touched, because
   * `stp.check_txn_customer_copy` requires the deposit's customer columns to equal its latest
   * MATCHED attempt. The attempt is the record; the deposit's columns are a copy the database
   * verifies at COMMIT.
   */
  private async matchOne(runId: string, txnId: string): Promise<string> {
    return withTx(this.db, async (tx) => {
      const candidates = await findMatchCandidates(tx, txnId);
      const decision = decideMatch(candidates);

      await recordAttempt(tx, txnId, decision);

      if (decision.result === 'MATCHED') {
        await copyCustomerToDeposit(tx, txnId, {
          customerId: decision.customerId,
          entryId: decision.entryId,
        });
        // The risk review, in this very transaction: crediting claims only what a review approved.
        await this.risk.open(tx, { kind: 'DEPOSIT', txnId });
        // Status stays PROCESSING: crediting takes it from here.
        return decision.result;
      }

      /**
       * Clear a customer this deposit no longer matches.
       *
       * Reached when the lease brings back a deposit that WAS matched and no longer is — its
       * whitelist entry was disabled while it waited to be credited. `trg_txn_customer_copy`
       * does not catch it: the trigger is `UPDATE OF customer_id, whitelist_entry_id`, and the
       * transition below writes neither, so it never fires. The
       * constraint stops you SETTING a customer that disagrees with the attempt; it cannot stop
       * the attempt changing underneath a customer already set.
       *
       * Without this the deposit lands in Waiting Confirm reading NO_CUSTOMER_MATCH while still
       * carrying the old customer — and the queue joins `customer.customer`, so the operator
       * sees a customer's name on the row that says no customer matched. It would also leave the
       * customer in place, which is whom crediting would credit.
       */
      await clearCustomerFromDeposit(tx, txnId);

      await this.status.transition(tx, {
        txnId,
        from: 'PROCESSING',
        to: 'WAITING_CONFIRM',
        // The two dictionaries do not use the same spelling — the attempt says NO_MATCH, the
        // deposit says NO_CUSTOMER_MATCH — and both are foreign keys.
        reason: WC_REASON_FOR[decision.result],
        actor: { userId: SYSTEM_USER_ID, requestId: runId },
        ...(decision.note ? { note: decision.note } : {}),
      });

      return decision.result;
    });
  }
}
