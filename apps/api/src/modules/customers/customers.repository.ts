import type { Ledger } from '@stp/rooroo-ex-client';
import { sql } from 'kysely';
import type { Queryable, Tx } from '../../common/db/db';
import { escapeLike } from '../deposits/escape-like';
import type { BalanceRow, CustomerRow } from './customer-response';

const COLUMNS = [
  'customer_id',
  'customer_name',
  'ledger_provider',
  'ledger_cpty_org',
  'ledger_cpty_account',
  'status',
  'note',
  'created_at',
  'updated_at',
] as const;

export interface CustomerFilter {
  readonly search?: string | undefined;
  readonly status?: string | undefined;
  readonly limit: number;
  readonly offset: number;
}

/** `customer.dict_customer_status`. Every one is reported, including the empty ones. */
export const CUSTOMER_STATUSES = ['ACTIVE', 'SUSPENDED', 'CLOSED', 'DELETED'] as const;

export type CustomerStatusCounts = Record<(typeof CUSTOMER_STATUSES)[number], number>;

/**
 * How many customers sit in each status, under the same search as the list.
 *
 * The console draws a tab per status with its count. It used to count the rows it was holding,
 * which is one page of at most 50 — so the tabs described the whole book while showing a slice,
 * and a 51st customer made every number quietly wrong.
 *
 * `search` is honoured; `status` deliberately is not. The tabs ARE the status filter, so a count
 * narrowed by the tab it labels would always read as its own page size. Honouring the search is
 * what makes the tabs agree with the rows underneath them — this is where it differs from
 * `stageCounts` on the deposits page, whose pipeline is a view of the whole system rather than a
 * refinement of a search.
 */
export async function customerStatusCounts(
  q: Queryable,
  filter: { readonly search?: string | undefined },
): Promise<CustomerStatusCounts> {
  let query = q
    .selectFrom('customer.customer')
    .select((eb) => ['status', eb.fn.countAll<string>().as('n')])
    .groupBy('status');

  if (filter.search?.trim()) {
    // Escaped, exactly as in listCustomers: an operator's own '%' would otherwise match
    // everything, and a count that reads as "no filter" is worse than no count.
    const term = `%${escapeLike(filter.search.trim())}%`;
    query = query.where((eb) =>
      eb.or([
        eb('customer_name', 'ilike', term),
        eb('ledger_cpty_org', 'ilike', term),
        eb('ledger_cpty_account', 'ilike', term),
      ]),
    );
  }

  const rows = await query.execute();
  const counts = Object.fromEntries(CUSTOMER_STATUSES.map((s) => [s, 0])) as Record<string, number>;
  for (const row of rows) {
    // A status the dictionary gains later is counted under its own key rather than dropped,
    // but it cannot appear in the returned map — the page would not have a tab for it anyway.
    if (row.status in counts) counts[row.status] = Number(row.n);
  }
  return counts as CustomerStatusCounts;
}

export async function listCustomers(
  q: Queryable,
  filter: CustomerFilter,
): Promise<{ rows: readonly CustomerRow[]; total: number }> {
  const where = <T>(query: T): T => {
    let b = query as ReturnType<typeof baseQuery>;
    // Deleted customers are gone from the book: they show only when asked for by name.
    b = filter.status ? b.where('status', '=', filter.status) : b.where('status', '<>', 'DELETED');
    if (filter.search?.trim()) {
      // Escaped, or an operator's own '%' or '_' becomes a wildcard and the result reads as
      // "no filter" — the same defect the deposits search had.
      const term = `%${escapeLike(filter.search.trim())}%`;
      b = b.where((eb) =>
        eb.or([
          eb('customer_name', 'ilike', term),
          eb('ledger_cpty_org', 'ilike', term),
          eb('ledger_cpty_account', 'ilike', term),
        ]),
      );
    }
    return b as T;
  };
  const baseQuery = () => q.selectFrom('customer.customer');

  const rows = await where(baseQuery())
    .select(COLUMNS)
    .orderBy('created_at', 'desc')
    .limit(filter.limit)
    .offset(filter.offset)
    .execute();

  const counted = await where(baseQuery())
    .select((eb) => eb.fn.countAll<string>().as('n'))
    .executeTakeFirstOrThrow();

  return {
    rows: await withBalances(q, rows as unknown as readonly CustomerRow[]),
    total: Number(counted.n),
  };
}

/**
 * Attaches the balances Integral last reported to each customer that has an account, in one
 * query for the whole page. Matched by the three account fields, exactly as Integral locates a
 * customer; ordered by currency so a row reads the same every time.
 */
export async function withBalances(
  q: Queryable,
  rows: readonly CustomerRow[],
): Promise<readonly CustomerRow[]> {
  const located = rows.filter(
    (r) =>
      r.ledger_provider !== null && r.ledger_cpty_org !== null && r.ledger_cpty_account !== null,
  );
  if (located.length === 0) return rows;
  const tuples = located.map(
    (r) => sql`(${r.ledger_provider}, ${r.ledger_cpty_org}, ${r.ledger_cpty_account})`,
  );
  const found = await q
    .selectFrom('stp.ledger_balance')
    .select([
      'ledger_provider',
      'ledger_cpty_org',
      'ledger_cpty_account',
      'currency',
      'balance',
      'available',
      'as_of',
      'source',
    ])
    .where(
      sql<boolean>`(ledger_provider, ledger_cpty_org, ledger_cpty_account) in (${sql.join(tuples)})`,
    )
    .orderBy('currency')
    .execute();
  const byAccount = new Map<string, BalanceRow[]>();
  for (const b of found) {
    const key = `${b.ledger_provider}\u0000${b.ledger_cpty_org}\u0000${b.ledger_cpty_account}`;
    const list = byAccount.get(key) ?? [];
    list.push(b);
    byAccount.set(key, list);
  }
  return rows.map((r) => ({
    ...r,
    balances:
      byAccount.get(
        `${r.ledger_provider}\u0000${r.ledger_cpty_org}\u0000${r.ledger_cpty_account}`,
      ) ?? [],
  }));
}

export async function findCustomer(q: Queryable, customerId: string): Promise<CustomerRow | null> {
  const row = await q
    .selectFrom('customer.customer')
    .select(COLUMNS)
    .where('customer_id', '=', customerId)
    .executeTakeFirst();
  return (row as CustomerRow | undefined) ?? null;
}

export async function insertCustomer(
  tx: Tx,
  input: {
    customerId: string;
    name: string;
    ledger: Ledger;
    note: string | null;
    actorId: string;
  },
): Promise<CustomerRow> {
  const row = await tx
    .insertInto('customer.customer')
    .values({
      customer_id: input.customerId,
      customer_name: input.name,
      ledger_provider: input.ledger.provider,
      ledger_cpty_org: input.ledger.cptyOrg,
      ledger_cpty_account: input.ledger.cptyAccount,
      // New customers start active. There is no approval step this sprint (`CLAUDE.md`), so a
      // pending state would be one nothing ever moves them out of.
      status: 'ACTIVE',
      note: input.note,
      created_by: input.actorId,
      updated_by: input.actorId,
    })
    .returning(COLUMNS)
    .executeTakeFirstOrThrow();
  return row as unknown as CustomerRow;
}

export async function updateCustomer(
  tx: Tx,
  customerId: string,
  changes: {
    name?: string;
    ledger?: Ledger;
    note?: string;
    status?: string;
  },
  actorId: string,
): Promise<CustomerRow | null> {
  const row = await tx
    .updateTable('customer.customer')
    .set({
      ...(changes.name === undefined ? {} : { customer_name: changes.name }),
      ...(changes.ledger === undefined
        ? {}
        : {
            ledger_provider: changes.ledger.provider,
            ledger_cpty_org: changes.ledger.cptyOrg,
            ledger_cpty_account: changes.ledger.cptyAccount,
          }),
      ...(changes.note === undefined ? {} : { note: changes.note }),
      ...(changes.status === undefined ? {} : { status: changes.status }),
      updated_by: actorId,
      // `updated_at` is set by `stp.touch_row`, which runs BEFORE UPDATE on this table.
    })
    .where('customer_id', '=', customerId)
    .returning(COLUMNS)
    .executeTakeFirst();
  return (row as CustomerRow | undefined) ?? null;
}
