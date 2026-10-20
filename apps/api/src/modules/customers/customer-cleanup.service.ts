import { Inject, Injectable, Logger } from '@nestjs/common';
import { sql } from 'kysely';
import type { AuditActor } from '../../common/audit/audit.service';
import type { Database } from '../../common/db/db';
import { DATABASE, SYSTEM_USER_ID } from '../../common/db/db';
import { withTx } from '../../common/db/with-tx';
import { CustomersService } from './customers.service';
import { WhitelistService } from './whitelist.service';

/**
 * Keeps the customer book free of what has ended.
 *
 * Two things, both done by the system user and both written like any other change (change-log row
 * and audit event):
 *
 *  - A whitelist entry that still points at a closed or deleted customer is switched off. Closing
 *    a customer already does this in the same transaction; this finds the entries that were left
 *    behind (customers closed before that rule, or any path that missed it).
 *  - A customer that has been closed for longer than the retention time on the Access policy
 *    page is deleted.
 */
@Injectable()
export class CustomerCleanupService {
  private readonly log = new Logger(CustomerCleanupService.name);

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly customers: CustomersService,
    private readonly whitelist: WhitelistService,
  ) {}

  /**
   * Switches off the entries of closed or deleted customers. Cheap when there is nothing to do:
   * one read, and no transaction. Called before a deposit is entered or processed, so a sender
   * that belongs to a customer who is gone is never taken for a usable one.
   */
  async sweepEntries(requestId: string): Promise<number> {
    const stale = await this.db
      .selectFrom('customer.whitelist_entry as e')
      .innerJoin('customer.customer as c', 'c.customer_id', 'e.customer_id')
      .select('e.entry_id')
      .where('e.status', '=', 'ACTIVE')
      .where('c.status', 'in', ['CLOSED', 'DELETED'])
      .limit(1)
      .executeTakeFirst();
    if (!stale) return 0;
    const actor = systemActor(requestId);
    const n = await withTx(this.db, (tx) =>
      this.whitelist.disableOrphaned(tx, SYSTEM_USER_ID, actor),
    );
    if (n > 0) this.log.log({ requestId, entries: n }, 'switched off entries of closed customers');
    return n;
  }

  /** Deletes the closed customers whose retention time has passed. Returns how many. */
  async deleteExpired(requestId: string): Promise<number> {
    const policy = await this.db
      .selectFrom('iam.security_policy')
      .select('closed_customer_retention_days as days')
      .executeTakeFirstOrThrow();
    const due = await this.db
      .selectFrom('customer.customer')
      .select('customer_id')
      .where('status', '=', 'CLOSED')
      // `updated_at` is when it was last touched, which for a closed customer is when it closed.
      .where(sql<boolean>`updated_at < now() - make_interval(days => ${policy.days})`)
      .execute();
    let deleted = 0;
    for (const c of due) {
      // One transaction each: a customer that cannot be deleted must not hold up the rest.
      try {
        await withTx(this.db, (tx) =>
          this.customers.applyDelete(tx, c.customer_id, SYSTEM_USER_ID, systemActor(requestId)),
        );
        deleted += 1;
      } catch (err: unknown) {
        this.log.error({ requestId, customerId: c.customer_id, err }, 'could not delete customer');
      }
    }
    if (deleted > 0) this.log.log({ requestId, customers: deleted }, 'deleted closed customers');
    return deleted;
  }

  async run(requestId: string): Promise<{ entriesDisabled: number; customersDeleted: number }> {
    const entriesDisabled = await this.sweepEntries(requestId);
    const customersDeleted = await this.deleteExpired(requestId);
    return { entriesDisabled, customersDeleted };
  }
}

function systemActor(requestId: string): AuditActor {
  return { userId: SYSTEM_USER_ID, requestId };
}
