import { Injectable } from '@nestjs/common';
import type { DepositStatus, WaitingConfirmReason } from '@stp/shared';
import type { AuditActor } from '../../common/audit/audit.service';
import { AuditService } from '../../common/audit/audit.service';
import type { Tx } from '../../common/db/db';
import { ApiError } from '../../common/db/pg-errors';

/**
 * The status machine, from `CLAUDE.md`:
 *
 *   NEW             → PROCESSING
 *   PROCESSING      → DONE | WAITING_CONFIRM | FAILED
 *   WAITING_CONFIRM → PROCESSING (retry / re-match) | FAILED (mark failed, reason required)
 *
 * DONE and FAILED are final, and `stp.guard_final` refuses to change them at all. Written as
 * data rather than as `if` statements so the whole machine can be read in one place, and so a
 * new transition is a line here instead of a branch somewhere.
 */
const ALLOWED: Readonly<Record<DepositStatus, readonly DepositStatus[]>> = {
  NEW: ['PROCESSING'],
  PROCESSING: ['DONE', 'WAITING_CONFIRM', 'FAILED'],
  WAITING_CONFIRM: ['PROCESSING', 'FAILED'],
  DONE: [],
  FAILED: [],
};

export interface TransitionInput {
  readonly txnId: string;
  /**
   * The status the caller believes the deposit is in. Required, not optional: it becomes
   * `where status = from` on the UPDATE, so a caller that lost a race to another match-engine
   * instance or to an operator changes no rows and is told, instead of overwriting a decision
   * it never saw.
   */
  readonly from: DepositStatus;
  readonly to: DepositStatus;
  /** Required for WAITING_CONFIRM, refused otherwise. */
  readonly reason?: WaitingConfirmReason | undefined;
  /** Required for FAILED (decisions.md §5). Goes on the history row. */
  readonly note?: string | undefined;
  /** The operator, or the SYSTEM user for the engine's own work. */
  readonly actor: AuditActor;
  /** Only meaningful for PROCESSING: when the next retry is due. */
  readonly nextRetryAt?: Date | null | undefined;
}

/**
 * The only code that changes `stp.deposit_transaction.status`.
 *
 * `CLAUDE.md`: "Only `StatusService.transition` changes `status`; each transition writes
 * `stp.status_history` and an audit event." Everything else in the system asks this service to
 * move a deposit, which is what keeps the history complete — a status changed by a direct
 * UPDATE somewhere would leave a deposit whose past cannot be reconstructed.
 *
 * It also owns the three columns the status is tied to by check constraints, because they are
 * not separate facts from the status:
 *   - `claimed_at`    — `ck_txn_claimed`: set exactly when PROCESSING
 *   - `wc_reason`     — `ck_txn_wc_reason`: set exactly when WAITING_CONFIRM
 *   - `next_retry_at` — `ck_txn_retry`: only ever set while PROCESSING
 */
@Injectable()
export class StatusService {
  constructor(private readonly audit: AuditService) {}

  async transition(tx: Tx, input: TransitionInput): Promise<void> {
    this.check(input);

    const row = await tx
      .updateTable('stp.deposit_transaction')
      .set({
        status: input.to,
        // PROCESSING means "an engine run holds this deposit". The lease is the claim time:
        // a run that dies leaves a stale `claimed_at` for the next run to pick up.
        claimed_at: input.to === 'PROCESSING' ? new Date() : null,
        wc_reason: input.to === 'WAITING_CONFIRM' ? (input.reason ?? null) : null,
        next_retry_at: input.to === 'PROCESSING' ? (input.nextRetryAt ?? null) : null,
      })
      .where('txn_id', '=', input.txnId)
      .where('status', '=', input.from)
      .returning(['txn_id', 'status', 'row_version'])
      .executeTakeFirst();

    if (!row) {
      // Either the deposit is gone or it is no longer in `from`. Told apart because the two
      // need different answers: a missing deposit is a bad id, a moved one is a lost race the
      // caller may want to retry.
      const current = await tx
        .selectFrom('stp.deposit_transaction')
        .select('status')
        .where('txn_id', '=', input.txnId)
        .executeTakeFirst();
      if (!current) {
        throw new ApiError(404, 'DEPOSIT_NOT_FOUND', `No deposit with id ${input.txnId}.`);
      }
      throw new ApiError(
        409,
        'STATUS_CHANGED_MEANWHILE',
        `This deposit is now ${current.status}, not ${input.from}. Reload and try again.`,
      );
    }

    await tx
      .insertInto('stp.status_history')
      .values({
        txn_id: input.txnId,
        from_status: input.from,
        to_status: input.to,
        // `ck_history_wc_reason` mirrors the deposit's own rule on the history row.
        wc_reason: input.to === 'WAITING_CONFIRM' ? (input.reason ?? null) : null,
        changed_by: this.actorId(input.actor),
        note: input.note ?? null,
      })
      .execute();

    await this.audit.record(tx, {
      actor: input.actor,
      eventType: 'DEPOSIT_STATUS_SET',
      objectTable: 'stp.deposit_transaction',
      objectId: input.txnId,
      before: { status: input.from },
      after: { status: input.to, wc_reason: input.reason ?? null, row_version: row.row_version },
      ...(input.note ? { detail: { note: input.note } } : {}),
    });
  }

  /**
   * Everything that can be decided without touching the database.
   *
   * Checked before the UPDATE so the error names the actual problem. The database would catch
   * all of these too, but as a check-constraint violation naming a constraint — which tells an
   * operator nothing and a developer only where to start looking.
   */
  private check(input: TransitionInput): void {
    if (!ALLOWED[input.from].includes(input.to)) {
      throw new ApiError(
        422,
        'INVALID_STATUS_TRANSITION',
        `A deposit cannot go from ${input.from} to ${input.to}.`,
      );
    }
    if (input.to === 'WAITING_CONFIRM' && !input.reason) {
      throw new ApiError(
        422,
        'WC_REASON_REQUIRED',
        'A deposit moved to Waiting Confirm must say what it is waiting for.',
      );
    }
    if (input.to !== 'WAITING_CONFIRM' && input.reason) {
      throw new ApiError(
        422,
        'WC_REASON_NOT_ALLOWED',
        `A reason only applies to Waiting Confirm, not to ${input.to}.`,
      );
    }
    if (input.to === 'FAILED' && !input.note?.trim()) {
      // decisions.md §5. FAILED is final, so this note is the only record of why a deposit was
      // closed without crediting anyone.
      throw new ApiError(422, 'FAILED_NOTE_REQUIRED', 'Marking a deposit failed needs a reason.');
    }
  }

  /** `stp.status_history.changed_by` is NOT NULL: every transition has someone behind it. */
  private actorId(actor: AuditActor): string {
    if (!actor.userId) {
      throw new ApiError(
        500,
        'NO_ACTOR_FOR_TRANSITION',
        'A status change cannot be recorded without an acting user.',
      );
    }
    return actor.userId;
  }
}
