import { sql } from 'kysely';
import type { Queryable, Tx } from '../../common/db/db';
import { escapeLike } from '../deposits/escape-like';
import type { WhitelistRow } from './whitelist-response';

const COLUMNS = [
  'e.entry_id',
  'e.customer_id',
  'c.customer_name',
  'e.entry_type',
  'e.label',
  'e.currency',
  'e.account_name',
  'e.institution_code',
  'e.account_number',
  'e.address',
  'e.network',
  'e.memo_tag',
  'e.note',
  'e.shared_account_reason',
  'e.status',
  'e.created_at',
  'e.updated_at',
] as const;

const base = (q: Queryable) =>
  q
    .selectFrom('customer.whitelist_entry as e')
    .innerJoin('customer.customer as c', 'c.customer_id', 'e.customer_id');

/** `customer.dict_entry_type`. Both are reported, including the empty one. */
export const WHITELIST_ENTRY_TYPES = ['FIAT_ACCOUNT', 'CRYPTO_ADDRESS'] as const;

export type WhitelistTypeCounts = Record<(typeof WHITELIST_ENTRY_TYPES)[number], number>;

/**
 * How many entries of each kind, under the same customer and search as the list.
 *
 * `entryType` is deliberately not honoured — the tabs ARE that filter. `status` IS honoured, like
 * the customer and the search: it narrows the rows under the tabs, so a count that ignored it would
 * disagree with them (the list opens on Active, and the tabs counted Disabled entries too).
 *
 * The search reaches the label, the customer and the account holder's name, never the account
 * number or the address — the same rule as `listWhitelist`, and for a sharper reason here. A
 * count is a clean oracle: someone holding a candidate account number could confirm it exists
 * by watching a number change from 0 to 1, which is the question the masking refuses to answer.
 */
export async function whitelistTypeCounts(
  q: Queryable,
  filter: {
    readonly customerId?: string | undefined;
    readonly status?: string | undefined;
    readonly search?: string | undefined;
  },
): Promise<WhitelistTypeCounts> {
  let query = base(q)
    .select((eb) => ['e.entry_type', eb.fn.countAll<string>().as('n')])
    .groupBy('e.entry_type');

  if (filter.customerId) query = query.where('e.customer_id', '=', filter.customerId);
  if (filter.status) query = query.where('e.status', '=', filter.status);
  if (filter.search?.trim()) {
    const term = `%${escapeLike(filter.search.trim())}%`;
    query = query.where((eb) =>
      eb.or([
        eb('e.label', 'ilike', term),
        eb('c.customer_name', 'ilike', term),
        eb('e.account_name', 'ilike', term),
      ]),
    );
  }

  const rows = await query.execute();
  const counts = Object.fromEntries(WHITELIST_ENTRY_TYPES.map((t) => [t, 0])) as Record<
    string,
    number
  >;
  for (const row of rows) {
    if (row.entry_type in counts) counts[row.entry_type] = Number(row.n);
  }
  return counts as WhitelistTypeCounts;
}

export interface WhitelistFilter {
  readonly customerId?: string | undefined;
  readonly entryType?: string | undefined;
  readonly status?: string | undefined;
  readonly search?: string | undefined;
  readonly currency?: string | undefined;
  readonly network?: string | undefined;
  readonly institutionCode?: string | undefined;
  readonly limit: number;
  readonly offset: number;
}

export async function listWhitelist(
  q: Queryable,
  filter: WhitelistFilter,
): Promise<{ rows: readonly WhitelistRow[]; total: number }> {
  const where = <T>(query: T): T => {
    let b = query as ReturnType<typeof base>;
    if (filter.customerId) b = b.where('e.customer_id', '=', filter.customerId);
    if (filter.entryType) b = b.where('e.entry_type', '=', filter.entryType);
    if (filter.status) b = b.where('e.status', '=', filter.status);
    // Exact, not fuzzy: these come from dropdowns of values that exist. Case does not matter.
    if (filter.currency) {
      b = b.where(sql<boolean>`lower(e.currency) = lower(${filter.currency})`);
    }
    if (filter.network) b = b.where('e.network', '=', filter.network.toUpperCase());
    if (filter.institutionCode) {
      b = b.where('e.institution_code', '=', filter.institutionCode.toUpperCase());
    }
    if (filter.search?.trim()) {
      /**
       * The label, the customer and the account holder's name — never the account number or
       * the address. Searching those would give back by guess exactly what the masking
       * withholds: an attacker with a candidate account number could confirm it by searching.
       */
      const term = `%${escapeLike(filter.search.trim())}%`;
      b = b.where((eb) =>
        eb.or([
          eb('e.label', 'ilike', term),
          eb('c.customer_name', 'ilike', term),
          eb('e.account_name', 'ilike', term),
        ]),
      );
    }
    return b as T;
  };

  const rows = await where(base(q))
    .select(COLUMNS)
    .orderBy('e.created_at', 'desc')
    .limit(filter.limit)
    .offset(filter.offset)
    .execute();

  const counted = await where(base(q))
    .select((eb) => eb.fn.countAll<string>().as('n'))
    .executeTakeFirstOrThrow();

  return { rows: rows as unknown as readonly WhitelistRow[], total: Number(counted.n) };
}

export async function findWhitelistEntry(
  q: Queryable,
  entryId: string,
): Promise<WhitelistRow | null> {
  const row = await base(q).select(COLUMNS).where('e.entry_id', '=', entryId).executeTakeFirst();
  return (row as WhitelistRow | undefined) ?? null;
}

export async function insertWhitelistEntry(
  tx: Tx,
  input: {
    entryId: string;
    customerId: string;
    entryType: string;
    label: string;
    currency: string;
    sharedAccountReason: string | null;
    accountName: string | null;
    institutionCode: string | null;
    accountNumber: string | null;
    address: string | null;
    network: string | null;
    memoTag: string | null;
    note: string | null;
    actorId: string;
  },
): Promise<string> {
  const row = await tx
    .insertInto('customer.whitelist_entry')
    .values({
      entry_id: input.entryId,
      customer_id: input.customerId,
      entry_type: input.entryType,
      label: input.label,
      currency: input.currency,
      account_name: input.accountName,
      // As typed. `customer.whitelist_normalise` normalises and checks them as the row lands.
      institution_code: input.institutionCode,
      account_number: input.accountNumber,
      address: input.address,
      network: input.network,
      memo_tag: input.memoTag,
      note: input.note,
      shared_account_reason: input.sharedAccountReason,
      status: 'ACTIVE',
      created_by: input.actorId,
      updated_by: input.actorId,
    })
    .returning('entry_id')
    .executeTakeFirstOrThrow();
  return row.entry_id;
}

export async function updateWhitelistEntry(
  tx: Tx,
  entryId: string,
  changes: { label?: string; note?: string; status?: string; sharedAccountReason?: string },
  actorId: string,
): Promise<boolean> {
  const row = await tx
    .updateTable('customer.whitelist_entry')
    .set({
      ...(changes.label === undefined ? {} : { label: changes.label }),
      ...(changes.note === undefined ? {} : { note: changes.note }),
      ...(changes.status === undefined ? {} : { status: changes.status }),
      ...(changes.sharedAccountReason === undefined
        ? {}
        : { shared_account_reason: changes.sharedAccountReason }),
      updated_by: actorId,
    })
    .where('entry_id', '=', entryId)
    .returning('entry_id')
    .executeTakeFirst();
  return row !== undefined;
}

/**
 * The distinct values of the active entries of one kind, for the picker's filter dropdowns.
 *
 * Only ACTIVE entries, because only those identify a customer; and only what is not an account:
 * a currency, a network, an institution code. Never an account number or an address.
 */
export async function whitelistFacets(
  q: Queryable,
  entryType: string | undefined,
): Promise<{
  currencies: readonly string[];
  networks: readonly string[];
  institutionCodes: readonly string[];
}> {
  const kind = entryType ?? null;
  const { rows } = await sql<{ kind: string; value: string }>`
    select 'currency' as kind, currency as value from customer.whitelist_entry
      where status = 'ACTIVE' and (${kind}::text is null or entry_type = ${kind})
    union
    select 'network', network from customer.whitelist_entry
      where status = 'ACTIVE' and network is not null
        and (${kind}::text is null or entry_type = ${kind})
    union
    select 'institutionCode', institution_code from customer.whitelist_entry
      where status = 'ACTIVE' and institution_code is not null
        and (${kind}::text is null or entry_type = ${kind})
    order by 1, 2
  `.execute(q);
  const of = (k: string) => rows.filter((r) => r.kind === k).map((r) => r.value);
  return {
    currencies: of('currency'),
    networks: of('network'),
    institutionCodes: of('institutionCode'),
  };
}

/** An account, as stored (already normalised): what identifies a sender. */
export interface AccountRef {
  readonly entryType: string;
  readonly institutionCode: string | null;
  readonly accountNumber: string | null;
  readonly network: string | null;
  readonly address: string | null;
  readonly memoTag: string | null;
}

/** The condition "this entry is that account". */
const sameAccount = (a: AccountRef) =>
  a.entryType === 'FIAT_ACCOUNT'
    ? sql<boolean>`e.entry_type = 'FIAT_ACCOUNT' and e.institution_code = ${a.institutionCode} and e.account_number = ${a.accountNumber}`
    : sql<boolean>`e.entry_type = 'CRYPTO_ADDRESS' and e.network = ${a.network} and e.address = ${a.address} and coalesce(e.memo_tag, '') = coalesce(${a.memoTag}::text, '')`;

/** The other customers with an ACTIVE entry for this account, one row per customer. */
export async function findOtherAccountUsers(
  q: Queryable,
  account: AccountRef,
  customerId: string,
): Promise<
  readonly {
    customerId: string;
    customerName: string;
    customerStatus: string;
    label: string;
  }[]
> {
  const rows = await base(q)
    .select(['e.customer_id', 'c.customer_name', 'c.status as customer_status', 'e.label'])
    .where('e.status', '=', 'ACTIVE')
    .where('e.customer_id', '<>', customerId)
    .where(sameAccount(account))
    .orderBy('e.created_at')
    .execute();
  const seen = new Set<string>();
  return rows
    .filter((r) => !seen.has(r.customer_id) && Boolean(seen.add(r.customer_id)))
    .map((r) => ({
      customerId: r.customer_id,
      customerName: r.customer_name,
      customerStatus: r.customer_status,
      label: r.label,
    }));
}

/** Every entry of this customer for this account, in every asset and status. */
export async function listAccountEntries(
  q: Queryable,
  account: AccountRef,
  customerId: string,
): Promise<readonly WhitelistRow[]> {
  const rows = await base(q)
    .select(COLUMNS)
    .where('e.customer_id', '=', customerId)
    .where(sameAccount(account))
    .orderBy('e.currency')
    .orderBy('e.created_at')
    .execute();
  return rows as unknown as readonly WhitelistRow[];
}
