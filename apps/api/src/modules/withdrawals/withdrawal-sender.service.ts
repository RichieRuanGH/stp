import { Inject, Injectable, Logger } from '@nestjs/common';
import type { RooRooExClient, TransferResult } from '@stp/rooroo-ex-client';
import { AuditService, type AuditActor } from '../../common/audit/audit.service';
import { DATABASE, SYSTEM_USER_ID, type Database } from '../../common/db/db';
import { withTx } from '../../common/db/with-tx';
import { ROOROO_EX_CLIENT } from '../rooroo-ex/rooroo-ex.token';
import { upsertLedgerBalance } from '../stp/ledger-balance.repository';
import {
  claimPending,
  insertCalls,
  lockStuck,
  settleProcessing,
  type ClaimedWithdrawal,
} from './withdrawal.repository';
import { PENDING_STALE_SECONDS, SEND_LEASE_MINUTES } from './withdrawal.constants';
import { settlementOf, type Settlement } from './withdrawal-settlement';

const BATCH_SIZE = 10;

export interface SendingSummary {
  readonly claimed: number;
  readonly done: number;
  readonly failed: number;
  readonly needsReview: number;
  readonly swept: number;
  readonly errors: number;
}

const STUCK_REASON =
  'Sending started but never finished (the process may have stopped), so the customer may have ' +
  'been debited. Check Integral, then resolve it in the console; do not enter it again.';

const EVENT = {
  DONE: 'WITHDRAWAL_DONE',
  FAILED: 'WITHDRAWAL_FAILED',
  NEEDS_REVIEW: 'WITHDRAWAL_NEEDS_REVIEW',
} as const;

/**
 * Sends PENDING withdrawals to RooRooEx (下分), the way crediting sends deposits.
 *
 *   1. Claim: PENDING → PROCESSING, the attempt counted, committed before anything is sent.
 *   2. Ask the client to withdraw, outside any transaction. Just before it sends, the external
 *      transaction id is committed to the audit trail, so a crash mid-call leaves a name to look
 *      up on Integral.
 *   3. Commit the calls on their own, then settle: a refusal while settling must not roll back
 *      the evidence of a debit that may have happened.
 *
 * Nothing here ever sends an order twice. An outcome that is not a known refusal is NEEDS_REVIEW
 * and stays so until a person resolves it; an attempt that began and never finished is moved
 * there by the sweep, not retried.
 */
@Injectable()
export class WithdrawalSenderService {
  private readonly log = new Logger(WithdrawalSenderService.name);

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly audit: AuditService,
    @Inject(ROOROO_EX_CLIENT) private readonly client: RooRooExClient,
  ) {}

  async runOnce(
    runId: string,
    options: { onlyWithdrawalId?: string } = {},
  ): Promise<SendingSummary> {
    const actor: AuditActor = { userId: SYSTEM_USER_ID, requestId: runId };
    const counts = { claimed: 0, done: 0, failed: 0, needsReview: 0, swept: 0, errors: 0 };

    if (!options.onlyWithdrawalId) counts.swept = await this.sweepStuck(actor);

    const claimed = await withTx(this.db, (tx) =>
      claimPending(tx, {
        ...(options.onlyWithdrawalId ? { onlyId: options.onlyWithdrawalId } : {}),
        staleSeconds: PENDING_STALE_SECONDS,
        limit: BATCH_SIZE,
        changedBy: SYSTEM_USER_ID,
      }),
    );
    counts.claimed = claimed.length;

    for (const item of claimed) {
      try {
        const status = await this.sendOne(item, actor);
        if (status === 'DONE') counts.done += 1;
        else if (status === 'FAILED') counts.failed += 1;
        else counts.needsReview += 1;
      } catch (err) {
        // Left PROCESSING: once its lease runs out the sweep parks it for a person. Never retried
        // here, because it may have been sent.
        counts.errors += 1;
        this.log.error(
          { runId, withdrawalId: item.withdrawalId, err },
          'sending one withdrawal failed',
        );
      }
    }
    if (counts.claimed + counts.swept > 0)
      this.log.log({ runId, ...counts }, 'withdrawal run finished');
    return counts;
  }

  private async sendOne(item: ClaimedWithdrawal, actor: AuditActor): Promise<Settlement['status']> {
    const result = await this.client.withdraw(
      {
        ledger: item.ledger,
        currency: item.currency,
        amount: item.amount,
        reference: item.withdrawalId,
        externalTransactionId: item.externalTransactionId,
        notes: `STP withdrawal ${item.externalTransactionId}`,
      },
      {
        beforeSend: (externalTransactionId) =>
          withTx(this.db, (tx) =>
            this.audit.record(tx, {
              actor,
              eventType: 'WITHDRAWAL_ROOROO_CALLED',
              objectTable: 'stp.withdrawal_transaction',
              objectId: item.withdrawalId,
              detail: {
                phase: 'sending',
                call: 'withdrawAmount',
                attempt: item.attempt,
                externalTransactionId,
              },
            }),
          ),
      },
    );

    await withTx(this.db, (tx) => insertCalls(tx, item.withdrawalId, item.attempt, result.calls));
    const settlement = settlementOf(result, { currency: item.currency });
    await withTx(this.db, (tx) => this.settle(tx, item, result, settlement, actor));
    this.log.log(
      {
        withdrawalId: item.withdrawalId,
        attempt: item.attempt,
        outcome: result.outcome,
        status: settlement.status,
      },
      'withdrawal attempt finished',
    );
    return settlement.status;
  }

  private async settle(
    tx: Parameters<typeof settleProcessing>[0],
    item: ClaimedWithdrawal,
    result: TransferResult,
    settlement: Settlement,
    actor: AuditActor,
  ): Promise<void> {
    const moved = await settleProcessing(
      tx,
      item.withdrawalId,
      settlement.status === 'DONE'
        ? settlement
        : { status: settlement.status, reason: settlement.reason },
      SYSTEM_USER_ID,
    );
    if (!moved) return;
    await this.audit.record(tx, {
      actor,
      eventType: EVENT[settlement.status],
      objectTable: 'stp.withdrawal_transaction',
      objectId: item.withdrawalId,
      detail: {
        outcome: result.outcome,
        externalTransactionId: item.externalTransactionId,
        ...(settlement.status === 'DONE' ? {} : { reason: settlement.reason }),
      },
    });

    // A confirmed debit tells us the balance it left; keep it as the latest figure we know.
    if (result.outcome === 'CONFIRMED' && settlement.status === 'DONE') {
      const c = result.confirmed;
      if (c.balance !== null && c.available !== null) {
        await upsertLedgerBalance(tx, {
          ledger: item.ledger,
          currency: c.currency,
          balance: c.balance,
          available: c.available,
          source: 'WITHDRAWAL',
          asOf: c.occurredAt ?? result.calls[result.calls.length - 1]?.calledAt ?? new Date(),
        });
      }
    }
  }

  /** Orders whose attempt began and never finished go to a person; they are not sent again. */
  private async sweepStuck(actor: AuditActor): Promise<number> {
    return withTx(this.db, async (tx) => {
      const ids = await lockStuck(tx, SEND_LEASE_MINUTES);
      for (const id of ids) {
        await settleProcessing(
          tx,
          id,
          { status: 'NEEDS_REVIEW', reason: STUCK_REASON },
          SYSTEM_USER_ID,
        );
        await this.audit.record(tx, {
          actor,
          eventType: 'WITHDRAWAL_NEEDS_REVIEW',
          objectTable: 'stp.withdrawal_transaction',
          objectId: id,
          detail: { outcome: 'STUCK', reason: STUCK_REASON },
        });
      }
      return ids.length;
    });
  }
}
