import { Injectable } from '@nestjs/common';
import type { AuditActor } from '../../common/audit/audit.service';
import { ApiError } from '../../common/db/pg-errors';
import { EntryLockService } from './entry-lock.service';
import type { LockHolder, LockLease } from './entry-lock.repository';
import { WithdrawalBalanceService, type CurrencyFigures } from './withdrawal-balance.service';

export interface EntrySession {
  readonly sessionToken: string;
  readonly expiresAt: Date;
  readonly hardExpiresAt: Date;
  readonly figures: readonly CurrencyFigures[];
}

const unavailable = (reason: string) =>
  new ApiError(
    503,
    'BALANCE_UNAVAILABLE',
    'The balance could not be read from RooRooEx. Try again.',
    {
      details: { reason },
    },
  );

/**
 * An operator's visit to one customer: take the entry lock, read the live balance, and keep the
 * lock alive until they save or leave. The pieces are `EntryLockService` and
 * `WithdrawalBalanceService`; this is the order they are used in.
 */
@Injectable()
export class EntrySessionService {
  constructor(
    private readonly locks: EntryLockService,
    private readonly balances: WithdrawalBalanceService,
  ) {}

  async start(customerId: string, takeOver: boolean, actor: AuditActor): Promise<EntrySession> {
    await this.balances.customer(customerId);
    const lease = takeOver
      ? await this.locks.takeOver(customerId, actor)
      : await this.locks.acquire(customerId, actor);

    const result = await this.balances.refresh(customerId);
    if (!result.ok) {
      // A lock with nothing to show for it would only keep other operators out.
      await this.locks.release(lease.sessionToken);
      throw unavailable(result.reason);
    }
    return this.sessionOf(lease, result.figures);
  }

  async renew(token: string): Promise<LockLease> {
    return this.locks.renew(token);
  }

  /** Renews, then reads the balance again. A failed read keeps the lock. */
  async refresh(token: string): Promise<EntrySession> {
    const lease = await this.locks.renew(token);
    const result = await this.balances.refresh(lease.customerId);
    if (!result.ok) throw unavailable(result.reason);
    return this.sessionOf(lease, result.figures);
  }

  end(token: string): Promise<void> {
    return this.locks.release(token);
  }

  unlock(customerId: string, actor: AuditActor): Promise<void> {
    return this.locks.unlock(customerId, actor);
  }

  listLocks(exceptToken?: string): Promise<LockHolder[]> {
    return this.locks.listActive(exceptToken);
  }

  private sessionOf(lease: LockLease, figures: readonly CurrencyFigures[]): EntrySession {
    return {
      sessionToken: lease.sessionToken,
      expiresAt: lease.expiresAt,
      hardExpiresAt: lease.hardExpiresAt,
      figures,
    };
  }
}
