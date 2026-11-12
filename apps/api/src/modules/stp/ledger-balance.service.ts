import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Ledger, RooRooExClient } from '@stp/rooroo-ex-client';
import type { Database } from '../../common/db/db';
import { DATABASE } from '../../common/db/db';
import { withTx } from '../../common/db/with-tx';
import { ROOROO_EX_CLIENT } from '../rooroo-ex/rooroo-ex.token';
import { listRefreshTargets, storeRefreshedBalances } from './ledger-balance.repository';

/** What one refresh did. */
export interface BalanceRefreshSummary {
  /** Customer organisations asked about, one call each. */
  readonly organisations: number;
  /** Our accounts Integral reported on. */
  readonly accounts: number;
  /** Balances (one per currency) written. */
  readonly balances: number;
  /** Organisations whose call failed, and why. The rest were refreshed regardless. */
  readonly failures: readonly { readonly cptyOrg: string; readonly reason: string }[];
}

/**
 * Refreshes the balances kept locally for the customers' accounts from Integral.
 *
 * Integral has no call for one account's balances that fits "refresh everything": the one called
 * "Get All Customers Balance" is per organisation, signed from the broker's side and without the
 * account. `cptyOrgAccountCcyBalances` answers for every account under one organisation, so a
 * refresh makes one call per organisation our customers belong to, and keeps only the accounts
 * we hold — others under the same organisation are not ours to store.
 *
 * Read-only towards Integral. Two refreshes at once share one run.
 */
@Injectable()
export class LedgerBalanceService {
  private readonly logger = new Logger(LedgerBalanceService.name);
  private running: Promise<BalanceRefreshSummary> | null = null;

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(ROOROO_EX_CLIENT) private readonly client: RooRooExClient,
  ) {}

  refreshAll(): Promise<BalanceRefreshSummary> {
    this.running ??= this.run().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  /**
   * Refreshes only the given accounts, e.g. the ones the history sync just saw new events for. The
   * same calls as `refreshAll` (one per organisation), keeping only the named accounts. It does not
   * share `refreshAll`'s single run: two overlapping refreshes of the same account are harmless
   * (the newer figure wins, `as_of` guards the order).
   */
  refreshFor(ledgers: readonly Ledger[]): Promise<BalanceRefreshSummary> {
    return this.run(ledgers);
  }

  private async run(targets?: readonly Ledger[]): Promise<BalanceRefreshSummary> {
    const ours = targets ?? (await listRefreshTargets(this.db));
    // One call per (provider, organisation); the accounts we hold under it are what we keep.
    const byOrg = new Map<string, { provider: string; cptyOrg: string; accounts: Set<string> }>();
    for (const l of ours) {
      const key = `${l.provider}\u0000${l.cptyOrg}`;
      const entry = byOrg.get(key) ?? {
        provider: l.provider,
        cptyOrg: l.cptyOrg,
        accounts: new Set<string>(),
      };
      entry.accounts.add(l.cptyAccount);
      byOrg.set(key, entry);
    }

    let accounts = 0;
    let balances = 0;
    const failures: { cptyOrg: string; reason: string }[] = [];
    for (const org of byOrg.values()) {
      const answer = await this.client.accountBalances(org.provider, org.cptyOrg);
      if (!answer.ok) {
        this.logger.warn(`balance refresh failed for ${org.cptyOrg}: ${answer.reason}`);
        failures.push({ cptyOrg: org.cptyOrg, reason: answer.reason });
        continue;
      }
      const wanted = answer.accounts.filter((a) => org.accounts.has(a.ledger.cptyAccount));
      await withTx(this.db, async (tx) => {
        for (const account of wanted) {
          const ledger: Ledger = {
            provider: org.provider,
            cptyOrg: org.cptyOrg,
            cptyAccount: account.ledger.cptyAccount,
          };
          balances += await storeRefreshedBalances(tx, ledger, account.balances, answer.asOf);
        }
      });
      accounts += wanted.length;
    }
    return { organisations: byOrg.size, accounts, balances, failures };
  }
}
