import { Inject, Injectable, Logger } from '@nestjs/common';
import { isPositiveAmount, type WaitingConfirmReason } from '@stp/shared';
import { uuidv7 } from 'uuidv7';
import { APP_CONFIG, type AppConfig } from '../../config/app-config';
import { ApprovalsService } from '../iam/approvals/approvals.service';
import type { AuditActor } from '../../common/audit/audit.service';
import { AuditService } from '../../common/audit/audit.service';
import type { Database, Tx } from '../../common/db/db';
import { DATABASE } from '../../common/db/db';
import { ApiError } from '../../common/db/pg-errors';
import { withTx } from '../../common/db/with-tx';
import { decideMatch, WC_REASON_FOR, type MatchResult } from './decide-match';
import {
  clearCustomerFromDeposit,
  copyCustomerToDeposit,
  findMatchCandidates,
  recordAttempt,
} from './match-engine.repository';
import {
  describeCreditFailure,
  hasSuccessfulCredit,
  insertDepositMatch,
  insertManualQueryCall,
  insertRooRooRecord,
  type CreditFailure,
} from './crediting.repository';
import { CreditingService, trimDecimal } from './crediting.service';
import { DepositProcessor } from './deposit-processor';
import { StatusService } from './status.service';
import { RiskReviewService } from '../risk-core/risk-review.service';

/** What a re-match decided, for the operator looking at the screen. */
export interface RematchOutcome {
  readonly txnId: string;
  readonly result: MatchResult;
  /** The status the deposit ended in: PROCESSING when matched, WAITING_CONFIRM otherwise. */
  readonly status: 'PROCESSING' | 'WAITING_CONFIRM';
  /** The reason it is waiting on NOW. Null when it matched. */
  readonly reason: WaitingConfirmReason | null;
}

/**
 * What an operator can do to a deposit sitting in Waiting Confirm.
 *
 * Five reasons are left (`stp.dict_wc_reason`), and what helps depends on the reason and, for
 * RooRoo failures, on what Integral answered:
 *
 *   NO_CUSTOMER_MATCH     fix the whitelist (done elsewhere), then `rematch`
 *   CUSTOMER_SUSPENDED    fix the customer (elsewhere), then `rematch`
 *   MULTIPLE_CUSTOMERS    `rematch` naming the customer to credit
 *   ROOROO_DEPOSIT_FAILED `retryCredit` when nothing moved; `retryCredit` with `resend` or
 *                         `confirmCredited` when the outcome is unknown; `editDeposit` first when
 *                         the asset or the amount is what was wrong
 *   any                   `markFailed`
 *
 * `describe` reads the situation so the screen shows the right choices instead of all of them.
 *
 * Why this is a service of its own rather than more methods on `MatchEngineService`: the engine
 * is the scheduled, system-owned path, and everything it does is attributed to the SYSTEM user.
 * These are a person's actions on one deposit, attributed to that person, and they must answer
 * immediately — an operator who has just fixed the whitelist is looking at the screen.
 */
@Injectable()
export class ResolveService {
  private readonly log = new Logger(ResolveService.name);

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly status: StatusService,
    private readonly audit: AuditService,
    private readonly crediting: CreditingService,
    private readonly processor: DepositProcessor,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly approvals: ApprovalsService,
    private readonly risk: RiskReviewService,
  ) {}

  /**
   * Runs the match again, now, and reports what it decided.
   *
   * Synchronous on purpose. The engine only ever looks at NEW deposits and at PROCESSING ones
   * whose lease went stale — never at Waiting Confirm — so queueing the work would mean the
   * operator sees no change for up to five minutes, and in development, where the schedule is
   * off, no change ever.
   *
   * One transaction, so a deposit is never left in PROCESSING with no decision behind it: either
   * both legs land or neither does.
   */
  async rematch(
    txnId: string,
    actor: AuditActor,
    /** The customer the operator picked when more than one fits. Must be one of the candidates. */
    chosenCustomerId?: string,
  ): Promise<RematchOutcome> {
    const outcome = await withTx(this.db, async (tx) => {
      // The risk review decided this one. Re-matching would send it to a different customer to get
      // another answer, which is not a re-review: that is `RiskActionsService.reReview`, and it
      // keeps the same instruction.
      const waiting = await tx
        .selectFrom('stp.deposit_transaction')
        .select('wc_reason')
        .where('txn_id', '=', txnId)
        .forUpdate()
        .executeTakeFirst();
      if (waiting?.wc_reason === 'RISK_REJECTED' || waiting?.wc_reason === 'RISK_TIMEOUT') {
        throw new ApiError(
          409,
          'RISK_REVIEW_DECIDES',
          'The risk review stopped this deposit. Ask for a re-review of the same deposit, or mark it failed; it cannot be re-matched.',
        );
      }
      // `from: 'WAITING_CONFIRM'` is the race guard. Two operators on the same row, or one with
      // a stale page, changes no rows and is told what the status actually is.
      await this.status.transition(tx, {
        txnId,
        from: 'WAITING_CONFIRM',
        to: 'PROCESSING',
        actor,
      });

      let candidates = await findMatchCandidates(tx, txnId);
      if (chosenCustomerId) {
        candidates = candidates.filter((c) => c.customerId === chosenCustomerId);
        if (candidates.length === 0) {
          throw new ApiError(
            422,
            'CUSTOMER_NOT_A_CANDIDATE',
            'That customer is not one the sender account belongs to.',
          );
        }
      }
      const decision = decideMatch(candidates);

      // The attempt first: `stp.check_txn_customer_copy` reads the latest attempt, so the
      // deposit's customer columns are only ever a copy of a record that already exists.
      // A chosen customer is the operator's decision, recorded as theirs.
      const chosenBy = chosenCustomerId && decision.result === 'MATCHED' ? actor.userId : null;
      const attemptId = await recordAttempt(tx, txnId, decision, chosenBy ?? undefined);
      if (chosenBy) {
        await this.audit.record(tx, {
          actor,
          eventType: 'RECORD_CREATED',
          objectTable: 'stp.customer_match_attempt',
          objectId: attemptId,
          after: { txn_id: txnId, customer_id: chosenCustomerId, method: 'MANUAL' },
        });
      }

      if (decision.result === 'MATCHED') {
        await copyCustomerToDeposit(tx, txnId, {
          customerId: decision.customerId,
          entryId: decision.entryId,
        });
        // A new match is a new instruction: it needs its own risk review before it can be credited.
        await this.risk.open(tx, { kind: 'DEPOSIT', txnId });
        // Stays PROCESSING: matched is not credited, and crediting is the next slice. Calling
        // it DONE here would claim money moved.
        return {
          txnId,
          result: decision.result,
          status: 'PROCESSING' as const,
          reason: null,
        };
      }

      /**
       * Not matched any more, so the old customer columns have to go.
       *
       * Reachable only once crediting exists — nothing parks a MATCHED deposit today — but the
       * failure it prevents is a deferred constraint firing inside an operator's click, which is
       * a bad way to discover it. See `clearCustomerFromDeposit`.
       */
      await clearCustomerFromDeposit(tx, txnId);

      const reason = WC_REASON_FOR[decision.result];
      await this.status.transition(tx, {
        txnId,
        from: 'PROCESSING',
        to: 'WAITING_CONFIRM',
        // Decided fresh every time, never carried over: the row says what is wrong with this
        // deposit today, which is what the operator acts on.
        reason,
        actor,
        ...(decision.note ? { note: decision.note } : {}),
      });

      return { txnId, result: decision.result, status: 'WAITING_CONFIRM' as const, reason };
    });

    // Matched: credit it now, as a deposit entered by hand is. Fire-and-forget, and off where the
    // schedule is off; the schedule picks it up regardless.
    if (outcome.result === 'MATCHED') this.processor.kick(txnId);
    return outcome;
  }

  /**
   * What is wrong with a waiting deposit, and what the operator has to work with.
   *
   * Read fresh every time, never carried over: the screen shows how the deposit stands now.
   */
  async describe(txnId: string): Promise<Resolution> {
    const d = await this.db
      .selectFrom('stp.deposit_transaction as d')
      .leftJoin('customer.customer as c', 'c.customer_id', 'd.customer_id')
      .select([
        'd.txn_id',
        'd.status',
        'd.wc_reason',
        'd.currency',
        'd.amount',
        'd.customer_id',
        'c.customer_name',
        'c.status as customer_status',
        'c.ledger_provider',
        'c.ledger_cpty_org',
        'c.ledger_cpty_account',
      ])
      .where('d.txn_id', '=', txnId)
      .executeTakeFirst();
    if (!d) throw new ApiError(404, 'DEPOSIT_NOT_FOUND', `No deposit with id ${txnId}.`);

    const lastNote = await this.db
      .selectFrom('stp.status_history')
      .select('note')
      .where('txn_id', '=', txnId)
      .orderBy('history_id', 'desc')
      .limit(1)
      .executeTakeFirst();

    // The customers the latest match looked at: why it did not settle on one.
    const attempt = await this.db
      .selectFrom('stp.customer_match_attempt')
      .select('attempt_id')
      .where('txn_id', '=', txnId)
      .orderBy('attempt_id', 'desc')
      .limit(1)
      .executeTakeFirst();
    const candidates = attempt
      ? await this.db
          .selectFrom('stp.customer_match_candidate as k')
          .innerJoin('customer.customer as c', 'c.customer_id', 'k.customer_id')
          .select([
            'c.customer_id',
            'c.customer_name',
            'c.status',
            'c.ledger_cpty_org',
            'c.ledger_cpty_account',
          ])
          .where('k.attempt_id', '=', attempt.attempt_id)
          .distinct()
          .orderBy('c.customer_name')
          .execute()
      : [];

    const hasAccount = d.ledger_provider !== null;
    let failure: ResolutionFailure | null = null;
    if (d.wc_reason === 'ROOROO_DEPOSIT_FAILED') {
      const found = await describeCreditFailure(this.db, txnId);
      if (found) {
        const problems: ResolutionFailure['problems'] = [];
        if (found.kind === 'NOT_READY') {
          if (!hasAccount) problems.push('NO_ACCOUNT');
          if (!this.config.roorooEx.currencyMap[d.currency]) problems.push('NO_CURRENCY_MAP');
          if (!isPositiveAmount(trimDecimal(d.amount))) problems.push('BAD_AMOUNT');
        }
        failure = { ...found, problems };
      }
    }

    return {
      txnId,
      status: d.status,
      reason: d.wc_reason as WaitingConfirmReason | null,
      note: lastNote?.note ?? null,
      customer:
        d.customer_id && d.customer_name
          ? {
              customerId: d.customer_id,
              name: d.customer_name,
              status: d.customer_status ?? 'ACTIVE',
              ledgerProvider: d.ledger_provider,
              ledgerCptyOrg: d.ledger_cpty_org,
              ledgerCptyAccount: d.ledger_cpty_account,
            }
          : null,
      candidates: candidates.map((c) => ({
        customerId: c.customer_id,
        name: c.customer_name,
        status: c.status,
        hasAccount: c.ledger_cpty_account !== null,
      })),
      failure,
    };
  }

  /**
   * Tries the credit again, now, and says where the deposit ended up.
   *
   * What is safe depends on what the last attempt left behind:
   *   - nothing was sent, or Integral refused it: nothing moved, so just send it;
   *   - the outcome is unknown: it may have been credited, so it is sent again only when the
   *     operator says so (`resend`). The external transaction id is the same, so if the first
   *     one did go through Integral refuses this as a duplicate rather than booking it twice;
   *   - Integral accepted it earlier: never sent again — confirm it instead.
   */
  async retryCredit(
    txnId: string,
    actor: AuditActor,
    options: { readonly resend: boolean },
  ): Promise<{ readonly txnId: string; readonly status: string; readonly reason: string | null }> {
    const info = await this.describe(txnId);
    this.requireRooRooFailure(info);
    const kind = info.failure?.kind;
    if (kind === 'CREDITED') {
      throw new ApiError(
        422,
        'ALREADY_CREDITED',
        'Integral already accepted this credit. Confirm it with its transaction id instead of sending it again.',
      );
    }
    if (kind === 'UNKNOWN' && !options.resend) {
      throw new ApiError(
        409,
        'OUTCOME_UNKNOWN',
        'It is not known whether Integral credited this. Check Integral first: confirm it with the transaction id, or choose to send it again.',
      );
    }

    await this.crediting.runOnce(uuidv7(), {
      onlyTxnId: txnId,
      reopen: {
        actor,
        note: options.resend
          ? 'Operator chose to send the credit again (same external transaction id).'
          : 'Operator retried the credit.',
      },
      resend: options.resend && kind === 'UNKNOWN',
    });

    const now = await this.describe(txnId);
    return { txnId, status: now.status, reason: now.reason };
  }

  /**
   * The operator checked Integral, found the credit there, and gives its transaction id: the
   * deposit is Done without sending anything.
   *
   * Stored the way a credit Integral answered for is — a call-log row as evidence, a RooRoo record
   * and a pairing — except the call is the operator's own check (`QUERY_DEPOSIT`) and the pairing
   * is MANUAL, in their name. Only where a credit may exist: an unknown outcome, or one accepted
   * without an id. If Integral refused it, nothing was credited and there is nothing to confirm.
   */
  async confirmCredited(
    txnId: string,
    rooRooTransactionId: string,
    actor: AuditActor,
    reason?: string,
  ): Promise<{ readonly requestId?: string }> {
    const operatorId = actor.userId;
    if (!operatorId) throw new ApiError(401, 'NOT_SIGNED_IN', 'Please sign in.');
    const info = await this.describe(txnId);
    this.requireRooRooFailure(info);
    const kind = info.failure?.kind;
    if (kind !== 'UNKNOWN' && kind !== 'CREDITED') {
      throw new ApiError(
        422,
        'NOTHING_TO_CONFIRM',
        'Integral did not accept a credit for this deposit, so there is nothing to confirm. Retry it instead.',
      );
    }

    // A manual confirmation can be set to need a second person (`iam.approval_policy`). Then it
    // is only asked for here; approving it makes the same confirmation (`applyConfirm`).
    if (await this.approvals.isRequired('MANUAL_CONFIRM')) {
      const text = reason?.trim();
      if (!text) {
        throw new ApiError(
          400,
          'REASON_REQUIRED',
          'This confirmation needs a second person to approve it, and a reason for them to read.',
        );
      }
      const requestId = await this.approvals.submitNow(
        { ...actor, userId: operatorId },
        {
          type: 'MANUAL_CONFIRM',
          reason: text,
          txnId,
          // The key the schema compares with the RooRoo record that will be stored.
          proposed: { rooroo_deposit_id: rooRooTransactionId },
        },
      );
      return { requestId };
    }

    try {
      await withTx(this.db, (tx) =>
        this.applyConfirm(tx, txnId, rooRooTransactionId, operatorId, actor),
      );
    } catch (e) {
      // `rooroo_deposit_id` is unique: the same Integral id cannot stand for two deposits.
      if ((e as { code?: string }).code === '23505') {
        throw new ApiError(
          409,
          'ROOROO_ID_ALREADY_USED',
          `Transaction id ${rooRooTransactionId} is already recorded for another deposit.`,
        );
      }
      throw e;
    }
    return {};
  }

  /**
   * Records the confirmation and finishes the deposit, in the caller's transaction.
   *
   * `makerId` is the operator who found the credit; `actor` is who is acting now — the same person,
   * or the approver of their request, with `approval`. The pairing is MANUAL in the maker's name,
   * citing the request and its approver when there is one (the schema requires both).
   */
  async applyConfirm(
    tx: Tx,
    txnId: string,
    rooRooTransactionId: string,
    makerId: string,
    actor: AuditActor,
    approval?: { readonly requestId: string; readonly approvedBy: string },
  ): Promise<void> {
    const row = await tx
      .selectFrom('stp.deposit_transaction as d')
      .innerJoin('customer.customer as c', 'c.customer_id', 'd.customer_id')
      .select([
        'd.currency',
        'd.amount',
        'd.provider_txn_id',
        'c.ledger_provider',
        'c.ledger_cpty_org',
        'c.ledger_cpty_account',
      ])
      .where('d.txn_id', '=', txnId)
      .executeTakeFirstOrThrow();
    if (!row.ledger_provider || !row.ledger_cpty_org || !row.ledger_cpty_account) {
      throw new ApiError(422, 'NO_ACCOUNT', 'The customer has no RooRooEx account.');
    }

    await this.status.transition(tx, {
      txnId,
      from: 'WAITING_CONFIRM',
      to: 'PROCESSING',
      actor,
      note: `Operator confirmed on Integral: transaction id ${rooRooTransactionId}.`,
    });
    const callId = await insertManualQueryCall(tx, {
      txnId,
      operatorId: makerId,
      externalTransactionId: row.provider_txn_id,
      rooRooTransactionId,
    });
    const recordId = await insertRooRooRecord(tx, {
      rooRooDepositId: rooRooTransactionId,
      callId,
      source: 'MANUAL_QUERY',
      ledger: {
        provider: row.ledger_provider,
        cptyOrg: row.ledger_cpty_org,
        cptyAccount: row.ledger_cpty_account,
      },
      currency: row.currency,
      amount: trimDecimal(row.amount),
      externalRef: null,
      confirmRef: null,
      creditedAt: null,
      responseBody: { manual: true, transactionId: rooRooTransactionId },
    });
    await this.audit.record(tx, {
      actor,
      eventType: 'RECORD_CREATED',
      objectTable: 'stp.deposit_match',
      objectId: txnId,
      ...(approval ? { approvalRequestId: approval.requestId } : {}),
      after: { txn_id: txnId, rooroo_deposit_id: rooRooTransactionId, method: 'MANUAL' },
    });
    await insertDepositMatch(tx, {
      txnId,
      rooRooRecordId: recordId,
      mismatchFields: [],
      note: 'Confirmed by an operator against Integral.',
      manualBy: makerId,
      ...(approval ? { approval } : {}),
    });
    await this.status.transition(tx, {
      txnId,
      from: 'PROCESSING',
      to: 'DONE',
      actor,
      note: `Credited on RooRooEx, transactionId ${rooRooTransactionId} (confirmed by an operator)`,
    });
  }

  /**
   * Corrects the asset or the amount of a deposit that could not be sent because of it, or that
   * Integral refused. Not once a credit may have happened: changing the amount of money that
   * moved would rewrite what happened. The sender is never editable (the database refuses it:
   * it is the evidence of who paid); that is fixed on the whitelist instead.
   */
  async editDeposit(
    txnId: string,
    changes: { readonly asset?: string | undefined; readonly grossAmount?: string | undefined },
    note: string,
    actor: AuditActor,
  ): Promise<{ readonly asset: string; readonly grossAmount: string }> {
    const info = await this.describe(txnId);
    this.requireRooRooFailure(info);
    const kind = info.failure?.kind;
    if (kind !== 'NOT_READY' && kind !== 'NOT_SENT' && kind !== 'REFUSED') {
      throw new ApiError(
        422,
        'EDIT_NOT_ALLOWED',
        'This deposit may already have been credited, so its asset and amount cannot be changed.',
      );
    }
    const asset = changes.asset?.trim();
    const amount = changes.grossAmount?.trim();
    if (!asset && !amount) {
      throw new ApiError(400, 'VALIDATION_FAILED', 'This request changes nothing.');
    }
    if (amount !== undefined && !isPositiveAmount(amount)) {
      throw new ApiError(
        400,
        'VALIDATION_FAILED',
        'The amount must be a plain decimal above zero.',
      );
    }

    return withTx(this.db, async (tx) => {
      const before = await tx
        .selectFrom('stp.deposit_transaction')
        .select(['currency', 'amount'])
        .where('txn_id', '=', txnId)
        .where('status', '=', 'WAITING_CONFIRM')
        .forUpdate()
        .executeTakeFirst();
      if (!before) {
        throw new ApiError(409, 'STATUS_CHANGED_MEANWHILE', 'This deposit is no longer waiting.');
      }
      const after = await tx
        .updateTable('stp.deposit_transaction')
        .set({
          ...(asset ? { currency: asset } : {}),
          ...(amount ? { amount } : {}),
        })
        .where('txn_id', '=', txnId)
        .returning(['currency', 'amount'])
        .executeTakeFirstOrThrow();

      const said: string[] = [];
      if (asset && asset !== before.currency) said.push(`asset ${before.currency} → ${asset}`);
      if (amount && trimDecimal(after.amount) !== trimDecimal(before.amount)) {
        said.push(`amount ${trimDecimal(before.amount)} → ${trimDecimal(after.amount)}`);
      }
      // A history row with no change of status: the timeline should show the correction, and
      // the audit event below carries the full before and after.
      await tx
        .insertInto('stp.status_history')
        .values({
          txn_id: txnId,
          from_status: 'WAITING_CONFIRM',
          to_status: 'WAITING_CONFIRM',
          wc_reason: 'ROOROO_DEPOSIT_FAILED',
          changed_by: actor.userId as string,
          note: `Edited by an operator: ${said.join(', ') || 'no change'}. ${note}`,
        })
        .execute();
      await this.audit.record(tx, {
        actor,
        eventType: 'RECORD_UPDATED',
        objectTable: 'stp.deposit_transaction',
        objectId: txnId,
        before: { currency: before.currency, amount: before.amount },
        after: { currency: after.currency, amount: after.amount },
        detail: { note },
      });
      return { asset: after.currency, grossAmount: trimDecimal(after.amount) };
    });
  }

  private requireRooRooFailure(info: Resolution): void {
    if (info.status !== 'WAITING_CONFIRM') {
      throw new ApiError(
        409,
        'STATUS_CHANGED_MEANWHILE',
        `This deposit is now ${info.status}, not WAITING_CONFIRM. Reload and try again.`,
      );
    }
    if (info.reason !== 'ROOROO_DEPOSIT_FAILED' || !info.failure) {
      throw new ApiError(
        422,
        'NOT_A_ROOROO_FAILURE',
        'This action is for a deposit that waits on a RooRoo failure.',
      );
    }
  }

  /**
   * Closes a deposit without crediting anyone.
   *
   * FAILED is final and `stp.guard_final` refuses to move it afterwards, so the note is the only
   * record of why — and the question gets asked months later by someone who was not there.
   * `StatusService` already refuses a blank one (decisions.md §5); this adds no second rule.
   */
  async markFailed(txnId: string, reason: string, actor: AuditActor): Promise<void> {
    await withTx(this.db, async (tx) => {
      /**
       * Not once RooRooEx has accepted a credit. The money has reached the customer's ledger,
       * and FAILED is final: the record would say nobody was credited, for good. What such a
       * deposit needs is a confirmation, not a closing.
       */
      if (await hasSuccessfulCredit(tx, txnId)) {
        throw new ApiError(
          422,
          'CREDITED_CANNOT_FAIL',
          'This deposit was credited on RooRooEx, so it cannot be marked failed. Confirm the credit instead.',
        );
      }
      await this.status.transition(tx, {
        txnId,
        from: 'WAITING_CONFIRM',
        to: 'FAILED',
        note: reason,
        actor,
      });
    });
    this.log.log({ txnId, actor: actor.userId }, 'deposit marked failed by an operator');
  }

  /** Kept so a caller cannot silently construct an unreachable action. */
  assertResolvable(reason: WaitingConfirmReason): void {
    if (!REMATCHABLE.includes(reason)) {
      throw new ApiError(
        422,
        'REMATCH_NOT_APPLICABLE',
        `A deposit waiting on ${reason} is not resolved by matching it again.`,
      );
    }
  }
}

/**
 * The reasons a re-match can actually fix.
 *
 * All three are about which customer the money belongs to, which is the only question
 * `decideMatch` answers. Running it again on a RooRoo failure would reach the same decision it
 * already reached and change nothing — except that the deposit would leave and re-enter this
 * queue, writing two history rows that say nothing happened.
 */
export const REMATCHABLE: readonly WaitingConfirmReason[] = [
  'NO_CUSTOMER_MATCH',
  'MULTIPLE_CUSTOMERS',
  'CUSTOMER_SUSPENDED',
];

/** What `ResolveService.describe` tells the screen. */
export interface Resolution {
  readonly txnId: string;
  readonly status: string;
  readonly reason: WaitingConfirmReason | null;
  /** The latest status-history note: usually why it is waiting, in words. */
  readonly note: string | null;
  /** The customer the deposit is matched to, when it is. Set for RooRoo failures. */
  readonly customer: {
    readonly customerId: string;
    readonly name: string;
    readonly status: string;
    readonly ledgerProvider: string | null;
    readonly ledgerCptyOrg: string | null;
    readonly ledgerCptyAccount: string | null;
  } | null;
  /** The customers the latest match looked at, and in what state each is. */
  readonly candidates: readonly {
    readonly customerId: string;
    readonly name: string;
    readonly status: string;
    readonly hasAccount: boolean;
  }[];
  /** For ROOROO_DEPOSIT_FAILED: what the credit attempts left behind. */
  readonly failure: ResolutionFailure | null;
}

export type ResolutionFailure = CreditFailure & {
  /** For NOT_READY: what is not usable yet. */
  readonly problems: ('NO_ACCOUNT' | 'NO_CURRENCY_MAP' | 'BAD_AMOUNT')[];
};
