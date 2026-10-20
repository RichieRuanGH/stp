import { Inject, Injectable, Logger } from '@nestjs/common';
import { LEDGER_PART, type Ledger, type RooRooExClient } from '@stp/rooroo-ex-client';
import type { AuditActor } from '../../common/audit/audit.service';
import type { Database } from '../../common/db/db';
import { DATABASE } from '../../common/db/db';
import { ApiError } from '../../common/db/pg-errors';
import { withTx } from '../../common/db/with-tx';
import { ROOROO_EX_CLIENT } from '../rooroo-ex/rooroo-ex.token';
import { storeRefreshedBalances } from '../stp/ledger-balance.repository';
import { CustomersService } from './customers.service';

/** What one sync did. */
export interface CustomerSyncSummary {
  /** Customer organisations Integral listed, each asked about once. */
  readonly organisations: number;
  /** Accounts (legal entities) found under them. */
  readonly accounts: number;
  /** Accounts that were not customers yet and now are. */
  readonly created: number;
  /** Accounts that need a second person's approval before they become customers. */
  readonly requested: number;
  /** Accounts that already were customers (any status) and were left as they are. */
  readonly existing: number;
  /** Balances (one per currency) stored for the new customers. */
  readonly balances: number;
  /** Accounts that could not become customers, and why. */
  readonly skipped: readonly {
    readonly cptyOrg: string;
    readonly cptyAccount: string;
    readonly reason: string;
  }[];
  /** Organisations whose balances could not be read, and why. The rest were synced regardless. */
  readonly failures: readonly { readonly cptyOrg: string; readonly reason: string }[];
}

/**
 * Brings the customer book in line with who exists on Integral.
 *
 *   1. "Get All Customers Balance" lists the customer organisations (only their names are used:
 *      that answer is per organisation and has no legal entity).
 *   2. For each organisation, "Get Customer Balance (All Legal Entities)" lists its legal
 *      entities — `provider`, `cptyOrg`, `cptyAccount` — with their balances.
 *   3. An account that is already a customer (matched on those three, whatever its status) is
 *      skipped. A new one becomes a customer through `CustomersService.create`, so it has its
 *      change-log row and audit event like one typed in the console, and its balances are stored.
 *
 * Kept as its own service and endpoint so anything that needs "pull the customers from Integral"
 * — a schedule, a script — calls this and nothing else. Read-only towards Integral. Two syncs at
 * once share one run.
 */
@Injectable()
export class RooRooCustomerSyncService {
  private readonly logger = new Logger(RooRooCustomerSyncService.name);
  private running: Promise<CustomerSyncSummary> | null = null;

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(ROOROO_EX_CLIENT) private readonly client: RooRooExClient,
    private readonly customers: CustomersService,
  ) {}

  syncAll(actor: AuditActor): Promise<CustomerSyncSummary> {
    this.running ??= this.run(actor).finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async run(actor: AuditActor): Promise<CustomerSyncSummary> {
    const { provider } = await this.customers.ledgerDefaults();
    if (!provider) {
      throw new ApiError(
        502,
        'ROOROO_SYNC_FAILED',
        'The RooRooEx connection is not set up, so there is no provider to ask about.',
      );
    }
    const listed = await this.client.customerOrgs();
    if (!listed.ok) {
      throw new ApiError(
        502,
        'ROOROO_SYNC_FAILED',
        `RooRooEx customers could not be listed: ${listed.reason}`,
      );
    }

    let accounts = 0;
    let created = 0;
    let existing = 0;
    let balances = 0;
    let requested = 0;
    const skipped: { cptyOrg: string; cptyAccount: string; reason: string }[] = [];
    const failures: { cptyOrg: string; reason: string }[] = [];

    for (const cptyOrg of listed.orgs) {
      const answer = await this.client.accountBalances(provider, cptyOrg);
      if (!answer.ok) {
        this.logger.warn(`customer sync: balances failed for ${cptyOrg}: ${answer.reason}`);
        failures.push({ cptyOrg, reason: answer.reason });
        continue;
      }
      for (const account of answer.accounts) {
        accounts += 1;
        const ledger: Ledger = account.ledger;
        const invalid = [ledger.provider, ledger.cptyOrg, ledger.cptyAccount].some(
          (part) => !LEDGER_PART.test(part),
        );
        if (invalid) {
          skipped.push({
            cptyOrg: ledger.cptyOrg,
            cptyAccount: ledger.cptyAccount,
            reason: 'a name has characters or a length the system does not accept',
          });
          continue;
        }
        const known = await this.db
          .selectFrom('customer.customer')
          .select('customer_id')
          .where('ledger_provider', '=', ledger.provider)
          .where('ledger_cpty_org', '=', ledger.cptyOrg)
          .where('ledger_cpty_account', '=', ledger.cptyAccount)
          .executeTakeFirst();
        if (known) {
          existing += 1;
          continue;
        }
        try {
          const made = await this.customers.create(
            {
              // The legal entity's own name; with the organisation in front when they differ.
              name:
                ledger.cptyAccount === ledger.cptyOrg
                  ? ledger.cptyOrg
                  : `${ledger.cptyOrg} / ${ledger.cptyAccount}`,
              ledgerProvider: ledger.provider,
              ledgerCptyOrg: ledger.cptyOrg,
              ledgerCptyAccount: ledger.cptyAccount,
              note: 'Created by the RooRooEx customer sync.',
            },
            actor,
          );
          if (!made.applied) {
            // Creating customers needs a second person: it is asked for, and does not exist yet.
            requested += 1;
            continue;
          }
        } catch (e) {
          // Someone created the same account between the check and the insert: it exists now.
          if (e instanceof ApiError && e.code === 'DUPLICATE_LEDGER') {
            existing += 1;
            continue;
          }
          throw e;
        }
        created += 1;
        balances += await withTx(this.db, (tx) =>
          storeRefreshedBalances(tx, ledger, account.balances, answer.asOf),
        );
      }
    }
    return {
      organisations: listed.orgs.length,
      accounts,
      created,
      requested,
      existing,
      balances,
      skipped,
      failures,
    };
  }
}
