import { Inject, Injectable } from '@nestjs/common';
import { AuditService, type AuditActor } from '../../common/audit/audit.service';
import { DATABASE, type Database } from '../../common/db/db';
import { ApiError } from '../../common/db/pg-errors';
import { withTx } from '../../common/db/with-tx';
import {
  acquireLock,
  forceRelease,
  listActiveLocks,
  releaseLock,
  renewLock,
  takeOverLock,
  type LockHolder,
  type LockLease,
} from './entry-lock.repository';

const lost = () =>
  new ApiError(
    409,
    'ENTRY_LOCK_LOST',
    'Your entry for this customer has ended. Choose the customer again.',
  );

const seconds = (from: Date, to: Date) =>
  Math.max(0, Math.round((to.getTime() - from.getTime()) / 1000));

/**
 * One operator at a time enters a withdrawal for a customer.
 *
 * The lock is what makes the balance check mean something: two people looking at the same
 * withdrawable amount could each take all of it. It is a lease that the page renews, so a closed
 * tab frees the customer within two minutes, and it has a hard cap so an open tab cannot hold a
 * customer for ever. Taking over and unlocking go around the lock on purpose, and are audited.
 */
@Injectable()
export class EntryLockService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly audit: AuditService,
  ) {}

  async acquire(customerId: string, actor: AuditActor): Promise<LockLease> {
    const userId = this.userOf(actor);
    const result = await withTx(this.db, (tx) => acquireLock(tx, customerId, userId));
    if ('lease' in result) return result.lease;
    throw this.lockedBy(result.heldBy);
  }

  async takeOver(customerId: string, actor: AuditActor): Promise<LockLease> {
    const userId = this.userOf(actor);
    return withTx(this.db, async (tx) => {
      const { lease, previous } = await takeOverLock(tx, customerId, userId);
      if (previous) {
        await this.audit.record(tx, {
          actor,
          eventType: 'WITHDRAWAL_LOCK_TAKEN_OVER',
          objectTable: 'stp.withdrawal_entry_lock',
          objectId: customerId,
          detail: {
            previousHeldBy: previous.heldBy,
            previousHeldByName: previous.heldByName,
            heldForSeconds: seconds(previous.acquiredAt, new Date()),
            lastRenewedSecondsAgo: seconds(previous.renewedAt, new Date()),
          },
        });
      }
      return lease;
    });
  }

  async renew(token: string): Promise<LockLease> {
    const lease = await renewLock(this.db, token);
    if (!lease) throw lost();
    return lease;
  }

  async release(token: string): Promise<void> {
    await releaseLock(this.db, token);
  }

  /** Removes a customer's lock without taking it. Harmless when there is none. */
  async unlock(customerId: string, actor: AuditActor): Promise<void> {
    this.userOf(actor);
    await withTx(this.db, async (tx) => {
      const removed = await forceRelease(tx, customerId);
      if (!removed) return;
      await this.audit.record(tx, {
        actor,
        eventType: 'WITHDRAWAL_LOCK_UNLOCKED',
        objectTable: 'stp.withdrawal_entry_lock',
        objectId: customerId,
        detail: {
          previousHeldBy: removed.heldBy,
          previousHeldByName: removed.heldByName,
          heldForSeconds: seconds(removed.acquiredAt, new Date()),
        },
      });
    });
  }

  listActive(exceptToken?: string): Promise<LockHolder[]> {
    return listActiveLocks(this.db, exceptToken);
  }

  private userOf(actor: AuditActor): string {
    if (!actor.userId) throw new ApiError(401, 'NOT_SIGNED_IN', 'Please sign in.');
    return actor.userId;
  }

  private lockedBy(holder: LockHolder): ApiError {
    return new ApiError(
      409,
      'CUSTOMER_LOCKED',
      `${holder.heldByName} is entering a withdrawal for this customer.`,
      {
        details: {
          heldByName: holder.heldByName,
          acquiredAt: holder.acquiredAt.toISOString(),
          renewedAt: holder.renewedAt.toISOString(),
        },
      },
    );
  }
}
