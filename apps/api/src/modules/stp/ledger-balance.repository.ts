import type { Ledger } from '@stp/rooroo-ex-client';
import { sql } from 'kysely';
import type { Queryable, Tx } from '../../common/db/db';

/** Where a stored balance was read from. See `stp.ledger_balance.source`. */
export type BalanceSource = 'DEPOSIT' | 'WITHDRAWAL' | 'REFRESH';

/**
 * Replaces the balance held locally for a ledger and currency with the one Integral just
 * reported — in the answer to a credit or a debit, or in a refresh.
 *
 * `asOf` is when Integral said it. A figure older than the one stored does not replace it, so two
 * credits settling out of order, or a refresh that was read before a credit and written after it,
 * cannot leave the older balance in place.
 *
 * `sourceRecordId` names the `rooroo_record` of the transfer the figure came from; a refresh has
 * none (the table insists on it: `ck_ledger_balance_record`).
 */
export async function upsertLedgerBalance(
  tx: Tx,
  input: {
    ledger: Ledger;
    currency: string;
    balance: string;
    available: string;
    source: BalanceSource;
    sourceRecordId?: string;
    asOf: Date;
  },
): Promise<void> {
  await sql`
    insert into stp.ledger_balance
      (ledger_provider, ledger_cpty_org, ledger_cpty_account, currency, balance, available,
       source, source_record_id, as_of)
    values (${input.ledger.provider}, ${input.ledger.cptyOrg}, ${input.ledger.cptyAccount},
            ${input.currency}, ${input.balance}::numeric, ${input.available}::numeric,
            ${input.source}, ${input.sourceRecordId ?? null}::bigint, ${input.asOf})
    on conflict (ledger_provider, ledger_cpty_org, ledger_cpty_account, currency) do update
      set balance = excluded.balance,
          available = excluded.available,
          source = excluded.source,
          source_record_id = excluded.source_record_id,
          as_of = excluded.as_of,
          updated_at = now()
      where stp.ledger_balance.as_of <= excluded.as_of
  `.execute(tx);
}

/**
 * Stores what a refresh read for one account: every currency it reported, as `REFRESH`. Returns
 * how many balances were written. Shared by the balance refresh and the customer sync, which read
 * the same answer and keep it the same way.
 */
export async function storeRefreshedBalances(
  tx: Tx,
  ledger: Ledger,
  balances: readonly { currency: string; balance: string; available: string }[],
  asOf: Date,
): Promise<number> {
  for (const b of balances) {
    await upsertLedgerBalance(tx, {
      ledger,
      currency: b.currency,
      balance: b.balance,
      available: b.available,
      source: 'REFRESH',
      asOf,
    });
  }
  return balances.length;
}

/**
 * The accounts a refresh should look for: every customer that has one and is not closed.
 * A customer with no account (created before accounts existed) cannot be asked about.
 */
export async function listRefreshTargets(q: Queryable): Promise<readonly Ledger[]> {
  const rows = await q
    .selectFrom('customer.customer')
    .select(['ledger_provider', 'ledger_cpty_org', 'ledger_cpty_account'])
    .where('status', 'not in', ['CLOSED', 'DELETED'])
    .where('ledger_provider', 'is not', null)
    .where('ledger_cpty_org', 'is not', null)
    .where('ledger_cpty_account', 'is not', null)
    .execute();
  return rows.map((r) => ({
    provider: r.ledger_provider as string,
    cptyOrg: r.ledger_cpty_org as string,
    cptyAccount: r.ledger_cpty_account as string,
  }));
}
