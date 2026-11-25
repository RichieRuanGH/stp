import { Inject, Injectable } from '@nestjs/common';
import { uuidv7 } from 'uuidv7';
import { AuditService, type AuditActor } from '../../common/audit/audit.service';
import { DATABASE, type Database, type Tx } from '../../common/db/db';
import { ApiError } from '../../common/db/pg-errors';
import { withTx } from '../../common/db/with-tx';
import { ApprovalsService } from '../iam/approvals/approvals.service';
import type { ApprovalRequestRow } from '../iam/approvals/approval-types';
import { deleteLockByToken, liveLockFor, lockRowForSubmit } from './entry-lock.repository';
import type { ManualWithdrawalDto } from './manual-withdrawal.dto';
import type { ResolveWithdrawalDto } from './withdrawal-query.dto';
import { compareDecimal, normalizeDecimal } from './withdrawal-amounts';
import { WithdrawalBalanceService } from './withdrawal-balance.service';
import {
  addHistory,
  callsOf,
  cancelPendingOrder,
  findPendingRequestByKey,
  findWithdrawalById,
  findWithdrawalByKey,
  historyOf,
  insertWithdrawal,
  listWithdrawals,
  lockForCancel,
  resolveReview,
  toWithdrawalResponse,
  transactionIdTaken,
  type NewWithdrawal,
  type WithdrawalFilter,
  type WithdrawalRow,
} from './withdrawal.repository';
import { WithdrawalProcessor } from './withdrawal-processor';
import { RiskReviewService } from '../risk-core/risk-review.service';
import type {
  WithdrawalDetailResponse,
  WithdrawalListResponse,
  WithdrawalResponse,
} from './withdrawal-response';

/** The entry was stored (or had been already), or only asked for. */
export type WithdrawalEntryOutcome =
  | { readonly applied: true; readonly withdrawal: WithdrawalResponse; readonly created: boolean }
  | { readonly applied: false; readonly requestId: string };

const AMOUNT = /^\d+(\.\d{1,18})?$/;

const lost = () =>
  new ApiError(
    409,
    'ENTRY_LOCK_LOST',
    'Your entry for this customer has ended. Choose the customer again.',
  );
const duplicateId = () =>
  new ApiError(409, 'DUPLICATE_TRANSACTION_ID', 'This transaction ID was already entered.');

/** The parts of an entry that make two requests "the same entry". */
function contentOf(e: ManualWithdrawalDto | Record<string, unknown>) {
  const amount = String(e['amount'] ?? '');
  return {
    customerId: String(e['customerId'] ?? ''),
    transactionId: String(e['transactionId'] ?? ''),
    currency: String(e['currency'] ?? ''),
    amount: AMOUNT.test(amount) ? normalizeDecimal(amount) : amount,
    note: typeof e['note'] === 'string' && e['note'].trim() !== '' ? e['note'].trim() : null,
  };
}

/**
 * An operator entering a withdrawal by hand.
 *
 * Everything that must be true when the money is about to be asked for is checked here, on the
 * server's own figures: the customer can be debited, the operator holds the customer's entry lock,
 * RooRooEx's live balance less what is already reserved covers the amount, and the transaction id
 * is new. Nothing the page claimed about the balance is read.
 */
@Injectable()
export class WithdrawalService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly audit: AuditService,
    private readonly approvals: ApprovalsService,
    private readonly balances: WithdrawalBalanceService,
    private readonly processor: WithdrawalProcessor,
    private readonly risk: RiskReviewService,
  ) {}

  async enter(
    body: ManualWithdrawalDto,
    sessionToken: string,
    idempotencyKey: string,
    actor: AuditActor,
  ): Promise<WithdrawalEntryOutcome> {
    const userId = actor.userId;
    if (!userId) throw new ApiError(401, 'NOT_SIGNED_IN', 'Please sign in.');

    // A repeat of a request already handled is answered as the first was, before anything else is
    // looked at: its lock is gone by now, and that must not turn a success into a failure.
    const earlier = await this.earlierAnswer(idempotencyKey, body, userId);
    if (earlier) return earlier;

    const { reason, ...entry } = body;
    const amount = body.amount.trim();
    const currency = body.currency.trim();
    if (!AMOUNT.test(amount) || compareDecimal(amount, '0') <= 0) {
      throw new ApiError(422, 'INVALID_AMOUNT', 'The amount must be a number above zero.');
    }

    const customer = await this.balances.customer(body.customerId);
    if (!(await liveLockFor(this.db, sessionToken, body.customerId, userId))) {
      // The lock may be gone because a twin of this request has just been stored and released it.
      const twin = await this.earlierAnswer(idempotencyKey, body, userId);
      if (twin) return twin;
      throw lost();
    }

    // Reserved is read before RooRooEx is asked (inside `refresh`); a failed read stops here.
    const read = await this.balances.refresh(body.customerId);
    if (!read.ok) {
      throw new ApiError(
        503,
        'BALANCE_UNAVAILABLE',
        'The balance could not be read from RooRooEx. Try again.',
        {
          details: { reason: read.reason },
        },
      );
    }
    const figures = read.figures.find((f) => f.currency === currency);
    const seen = {
      roorooAvailable: figures?.roorooAvailable ?? '0',
      reserved: figures?.reserved ?? '0',
      withdrawable: figures?.withdrawable ?? '0',
    };
    if (compareDecimal(amount, seen.withdrawable) > 0) {
      throw new ApiError(
        422,
        'INSUFFICIENT_AVAILABLE_BALANCE',
        `The most that can be withdrawn now is ${seen.withdrawable} ${currency}.`,
        { details: { ...seen, currency, checkedAt: read.asOf.toISOString() } },
      );
    }

    if (await transactionIdTaken(this.db, body.transactionId)) {
      // The id may be this very request's, stored by a twin a moment ago: answer as the twin was.
      const twin = await this.earlierAnswer(idempotencyKey, body, userId);
      if (twin) return twin;
      throw duplicateId();
    }

    const content = contentOf({ ...entry, amount, currency });
    if (await this.approvals.isRequired('WITHDRAWAL_ENTRY')) {
      const text = reason?.trim();
      if (!text) {
        throw new ApiError(
          400,
          'REASON_REQUIRED',
          'This entry needs a second person to approve it, and a reason for them to read.',
        );
      }
      const requestId = await withTx(this.db, async (tx) => {
        // As for an order: the lock is held to the end of the transaction and released in it, so
        // the next operator sees this request's reservation.
        const lock = await lockRowForSubmit(tx, sessionToken, body.customerId, userId);
        if (!lock) {
          const twin = await findPendingRequestByKey(tx, idempotencyKey);
          if (twin) return twin;
          throw lost();
        }
        const id = await this.approvals.submit(
          tx,
          { ...actor, userId },
          {
            type: 'WITHDRAWAL_ENTRY',
            reason: text,
            proposed: {
              event_id: idempotencyKey,
              payload: content,
              figures: { ...seen, checkedAt: read.asOf.toISOString() },
            },
          },
        );
        await deleteLockByToken(tx, sessionToken);
        return id;
      });
      return { applied: false, requestId };
    }

    const order: NewWithdrawal = {
      withdrawalId: uuidv7(),
      externalTransactionId: body.transactionId,
      idempotencyKey,
      customerId: body.customerId,
      ledger: customer.ledger,
      currency,
      amount,
      note: content.note,
      roorooAvailable: seen.roorooAvailable,
      reservedAmount: seen.reserved,
      checkedAt: read.asOf,
      requestBody: content,
      enteredBy: userId,
      approvalRequestId: null,
      approvedBy: null,
    };

    const stored = await withTx(this.db, async (tx) => {
      // The lock row is held until this transaction ends, so a take-over cannot slip in between
      // the check and the insert; it is deleted in the same transaction so the next operator
      // always sees this order's reservation.
      const lock = await lockRowForSubmit(tx, sessionToken, body.customerId, userId);
      if (!lock) {
        // Lost the race to a twin of this same request: it has stored the order by now.
        const twin = await findWithdrawalByKey(tx, idempotencyKey);
        if (twin) return { row: twin, created: false };
        throw lost();
      }
      await insertWithdrawal(tx, order);
      // The risk review is written with the order: it is not sent until that review approves it.
      await this.risk.open(tx, { kind: 'WITHDRAWAL', withdrawalId: order.withdrawalId });
      await this.recordEntered(tx, actor, order);
      await deleteLockByToken(tx, sessionToken);
      return { row: await findWithdrawalById(tx, order.withdrawalId), created: true };
    });
    if (!stored.row) throw new Error('a stored withdrawal could not be read back');
    // Sent now, not at the next tick: the operator is looking at it. After the commit, not waited for.
    if (stored.created) this.processor.kick(stored.row.withdrawal_id);
    return { applied: true, withdrawal: toWithdrawalResponse(stored.row), created: stored.created };
  }

  /**
   * What approving a manual withdrawal does: stores the order, in the approver's transaction, as
   * the maker's entry. The entry lock is not involved; the check was made when it was asked for.
   */
  async approveEntry(
    tx: Tx,
    request: ApprovalRequestRow,
    approver: AuditActor & { readonly userId: string },
  ): Promise<{ readonly withdrawalId: string }> {
    const proposed = request.proposed_data as {
      event_id?: string;
      payload?: ReturnType<typeof contentOf>;
      figures?: { roorooAvailable: string; reserved: string; checkedAt: string };
    };
    if (!proposed.event_id || !proposed.payload || !proposed.figures) {
      throw new ApiError(422, 'REQUEST_NOT_SUPPORTED', 'This withdrawal request cannot be stored.');
    }
    const p = proposed.payload;
    const customer = await this.balances.customer(p.customerId);
    const order: NewWithdrawal = {
      withdrawalId: uuidv7(),
      externalTransactionId: p.transactionId,
      idempotencyKey: proposed.event_id,
      customerId: p.customerId,
      ledger: customer.ledger,
      currency: p.currency,
      amount: p.amount,
      note: p.note,
      roorooAvailable: proposed.figures.roorooAvailable,
      reservedAmount: proposed.figures.reserved,
      checkedAt: new Date(proposed.figures.checkedAt),
      requestBody: p,
      enteredBy: request.requested_by,
      approvalRequestId: request.request_id,
      approvedBy: approver.userId,
    };
    await insertWithdrawal(tx, order);
    await this.risk.open(tx, { kind: 'WITHDRAWAL', withdrawalId: order.withdrawalId });
    await this.recordEntered(
      tx,
      { userId: request.requested_by, requestId: `approval-${request.request_id}` },
      order,
    );
    return { withdrawalId: order.withdrawalId };
  }

  /**
   * Cancels an order the risk review stopped (rejected or timed out) before anything was sent.
   *
   * The order stayed PENDING with its reservation held so that a re-review or a local release had
   * somewhere to land. Cancelling is the way out when neither is wanted: it ends the order and
   * frees the reservation. Refused for an order the risk review has not stopped: that one is
   * simply waiting, and cancelling it would be a different decision.
   */
  async cancelPending(withdrawalId: string, reason: string, actor: AuditActor): Promise<void> {
    const text = reason.trim();
    if (text.length < 5) {
      throw new ApiError(400, 'REASON_REQUIRED', 'Say why the order is cancelled, in at least five characters.');
    }
    const userId = actor.userId;
    if (!userId) throw new ApiError(401, 'NOT_SIGNED_IN', 'Please sign in.');
    await withTx(this.db, async (tx) => {
      const order = await lockForCancel(tx, withdrawalId);
      if (!order) throw new ApiError(404, 'WITHDRAWAL_NOT_FOUND', 'No such withdrawal.');
      if (order.status !== 'PENDING') {
        throw new ApiError(409, 'CANCEL_NOT_ALLOWED', `This withdrawal is ${order.status}, not PENDING.`);
      }
      if (order.reviewStatus !== 'REJECTED' && order.reviewStatus !== 'TIMEOUT') {
        throw new ApiError(
          409,
          'CANCEL_NOT_ALLOWED',
          'Only a withdrawal the risk review rejected or timed out can be cancelled.',
        );
      }
      await cancelPendingOrder(tx, withdrawalId, userId, `Cancelled after the risk review: ${text}`, text);
      await addHistory(tx, withdrawalId, 'PENDING', 'FAILED', userId, `Cancelled: ${text}`);
      await this.audit.record(tx, {
        actor,
        eventType: 'WITHDRAWAL_CANCELLED',
        objectTable: 'stp.withdrawal_transaction',
        objectId: withdrawalId,
        detail: { reviewStatus: order.reviewStatus, reason: text },
      });
    });
  }

  async list(filter: WithdrawalFilter): Promise<WithdrawalListResponse> {
    const { rows, total } = await listWithdrawals(this.db, filter);
    return { rows: rows.map(toWithdrawalResponse), total };
  }

  async detail(id: string): Promise<WithdrawalDetailResponse> {
    const row = await findWithdrawalById(this.db, id);
    if (!row) throw new ApiError(404, 'WITHDRAWAL_NOT_FOUND', 'No such withdrawal.');
    const [history, calls] = await Promise.all([historyOf(this.db, id), callsOf(this.db, id)]);
    return {
      withdrawal: toWithdrawalResponse(row),
      history: history.map((h) => ({
        fromStatus: h.from_status,
        toStatus: h.to_status,
        changedByName: h.display_name,
        reason: h.reason,
        changedAt: h.changed_at.toISOString(),
      })),
      calls: calls.map((c) => ({
        attemptNo: c.attempt_no,
        result: c.result as 'SUCCESS' | 'RETRYABLE' | 'FATAL',
        httpStatus: c.http_status,
        errorMessage: c.error_message,
        durationMs: c.duration_ms,
        calledAt: c.called_at.toISOString(),
      })),
    };
  }

  /**
   * A person closes an order whose outcome was never known, after checking Integral. Moves no
   * money and calls nothing: it records what they found, and releases (or settles) the reserved
   * amount. The order is never sent again either way.
   */
  async resolve(
    id: string,
    body: ResolveWithdrawalDto,
    actor: AuditActor,
  ): Promise<WithdrawalResponse> {
    const userId = actor.userId;
    if (!userId) throw new ApiError(401, 'NOT_SIGNED_IN', 'Please sign in.');
    const note = body.note.trim();
    if (note.length < 5) {
      throw new ApiError(
        422,
        'NOTE_TOO_SHORT',
        'Say what was checked, in at least five characters.',
      );
    }
    return withTx(this.db, async (tx) => {
      const moved = await resolveReview(tx, {
        withdrawalId: id,
        outcome: body.outcome,
        note,
        roorooTransactionId: body.roorooTransactionId ?? null,
        resolvedBy: userId,
      });
      if (!moved) {
        const row = await findWithdrawalById(tx, id);
        if (!row) throw new ApiError(404, 'WITHDRAWAL_NOT_FOUND', 'No such withdrawal.');
        throw new ApiError(
          409,
          'ALREADY_RESOLVED',
          row.status === 'DONE' || row.status === 'FAILED'
            ? 'This withdrawal has already been closed.'
            : 'This withdrawal is not waiting for review.',
        );
      }
      await this.audit.record(tx, {
        actor,
        eventType: 'WITHDRAWAL_RESOLVED',
        objectTable: 'stp.withdrawal_transaction',
        objectId: id,
        detail: { outcome: body.outcome, note },
      });
      const row = await findWithdrawalById(tx, id);
      if (!row) throw new Error('a resolved withdrawal could not be read back');
      return toWithdrawalResponse(row);
    });
  }

  /** Work for after an approval has committed: send the order it created. */
  kick(withdrawalId: string): void {
    this.processor.kick(withdrawalId);
  }

  private async earlierAnswer(
    key: string,
    body: ManualWithdrawalDto,
    userId: string,
  ): Promise<WithdrawalEntryOutcome | null> {
    const existing = await findWithdrawalByKey(this.db, key);
    if (existing) {
      const same =
        existing.entered_by === userId &&
        JSON.stringify(contentOf(existing.request_body as Record<string, unknown>)) ===
          JSON.stringify(contentOf(body));
      if (!same) {
        throw new ApiError(
          409,
          'IDEMPOTENCY_KEY_REUSED',
          'This key was already used for a different entry.',
        );
      }
      return { applied: true, withdrawal: toWithdrawalResponse(existing), created: false };
    }
    const requestId = await findPendingRequestByKey(this.db, key);
    return requestId ? { applied: false, requestId } : null;
  }

  private recordEntered(tx: Tx, actor: AuditActor, o: NewWithdrawal): Promise<void> {
    return this.audit.record(tx, {
      actor,
      eventType: 'WITHDRAWAL_ENTERED',
      objectTable: 'stp.withdrawal_transaction',
      objectId: o.withdrawalId,
      after: {
        customerId: o.customerId,
        externalTransactionId: o.externalTransactionId,
        currency: o.currency,
        amount: o.amount,
      },
      detail: { roorooAvailable: o.roorooAvailable, reserved: o.reservedAmount },
    });
  }
}

export type { WithdrawalRow };
