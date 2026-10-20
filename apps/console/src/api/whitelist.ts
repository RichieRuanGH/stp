import type { Page } from './empty';
import { PAGE_SIZE } from '../lib/use-paging';
import { isRequested, type RequestOpened } from './iam';
import { api, qs } from './http';
import type { WhitelistEntry, WhitelistEntryKind, WhitelistStatus } from './types';

/**
 * The whitelist boundary.
 *
 * This is the one place the console's words and the API's words for the same things are
 * reconciled:
 *
 *   console          API
 *   BANK             FIAT_ACCOUNT
 *   CRYPTO           CRYPTO_ADDRESS
 *   tag              memoTag
 *
 * A mapping that is wrong in one direction fails silently in different ways, which is why both
 * directions are tested: a field sent under the wrong name is refused as a validation error, but
 * a field READ under the wrong name renders as blank — an entry that looks like it has no
 * account on it, in the list that decides where money goes.
 *
 * What this module never does is normalise. `customer.check_account_parts` and
 * `customer.normalise_crypto_address` are the authority, the deposit side goes through the same
 * functions, and that shared normalisation is the whole reason a checksum-cased EVM deposit
 * matches a lower-cased whitelist entry. A second copy of the rule here would drift from them,
 * the way the SWIFT pattern already did once.
 */

/** What the API returns for one entry. Account details are in full. */
type ApiWhitelistEntry = {
  readonly entryId: string;
  readonly customerId: string;
  readonly customerName: string | null;
  readonly entryType: 'FIAT_ACCOUNT' | 'CRYPTO_ADDRESS';
  readonly label: string;
  readonly currency: string;
  readonly accountName: string | null;
  readonly institutionCode: string | null;
  readonly accountNumber: string | null;
  readonly address: string | null;
  readonly network: string | null;
  readonly memoTag: string | null;
  readonly note: string | null;
  readonly sharedAccountReason: string | null;
  readonly status: WhitelistStatus;
};

type ApiList = { readonly rows: readonly ApiWhitelistEntry[]; readonly total: number };

const TO_API: Record<WhitelistEntryKind, 'FIAT_ACCOUNT' | 'CRYPTO_ADDRESS'> = {
  BANK: 'FIAT_ACCOUNT',
  CRYPTO: 'CRYPTO_ADDRESS',
};

function toEntry(row: ApiWhitelistEntry): WhitelistEntry {
  return {
    entryId: row.entryId,
    customerId: row.customerId,
    // The API joins the customer, so this is never actually null; the fallback exists so one
    // odd row cannot blank a whole column.
    customerName: row.customerName ?? '',
    entryType: row.entryType === 'FIAT_ACCOUNT' ? 'BANK' : 'CRYPTO',
    label: row.label,
    currency: row.currency,
    accountName: row.accountName,
    institutionCode: row.institutionCode,
    accountNumber: row.accountNumber,
    address: row.address,
    network: row.network,
    tag: row.memoTag,
    status: row.status,
    note: row.note,
    sharedAccountReason: row.sharedAccountReason,
  };
}

export type WhitelistQuery = {
  readonly kind?: WhitelistEntryKind | undefined;
  readonly customerId?: string | undefined;
  readonly status?: WhitelistStatus | '' | undefined;
  readonly search?: string | undefined;
  /** Exactly this currency. A dropdown of values that exist, so no fuzziness. */
  readonly currency?: string | undefined;
  /** Crypto entries on this network. */
  readonly network?: string | undefined;
  /** Bank entries at this institution code. */
  readonly institutionCode?: string | undefined;
  /** Rows before the page asked for. Absent = the first page. */
  readonly offset?: number | undefined;
};

export async function listWhitelist(q: WhitelistQuery): Promise<Page<WhitelistEntry>> {
  const page = await api.get<ApiList>(
    `/api/v1/whitelist${qs({
      entryType: q.kind ? TO_API[q.kind] : undefined,
      customerId: q.customerId,
      status: q.status,
      search: q.search,
      currency: q.currency,
      network: q.network,
      institutionCode: q.institutionCode,
      limit: PAGE_SIZE,
      offset: q.offset,
    })}`,
  );
  return { rows: page.rows.map(toEntry), total: page.total, wired: true };
}

/** What the filter dropdowns of a whitelist picker offer: values that exist on active entries. */
export type WhitelistFacets = {
  readonly currencies: readonly string[];
  readonly networks: readonly string[];
  readonly institutionCodes: readonly string[];
};

export function whitelistFacets(kind: WhitelistEntryKind): Promise<WhitelistFacets> {
  return api.get<WhitelistFacets>(`/api/v1/whitelist/facets${qs({ entryType: TO_API[kind] })}`);
}

/** The Bank / Crypto tab counts, in the console's names. */
export async function whitelistCounts(
  q: {
    readonly customerId?: string | undefined;
    readonly status?: string | undefined;
    readonly search?: string | undefined;
  } = {},
): Promise<Record<WhitelistEntryKind, number>> {
  const counts = await api.get<{ FIAT_ACCOUNT: number; CRYPTO_ADDRESS: number }>(
    `/api/v1/whitelist/counts${qs({ customerId: q.customerId, status: q.status, search: q.search })}`,
  );
  return { BANK: counts.FIAT_ACCOUNT, CRYPTO: counts.CRYPTO_ADDRESS };
}

export type NewWhitelistEntry = {
  readonly customerId: string;
  readonly entryType: WhitelistEntryKind;
  readonly label: string;
  /** The assets: one entry is made for each. */
  readonly currencies: readonly string[];
  readonly note: string | null;
  /** Why — used only when a second person has to approve the change. */
  readonly reason?: string | undefined;
  /** Why the account is added although another customer uses it (see `checkWhitelistAccount`). */
  readonly sharedAccountReason?: string | undefined;
  // BANK only
  readonly accountName?: string | null;
  readonly institutionCode?: string | null;
  readonly accountNumber?: string | null;
  // CRYPTO only
  readonly address?: string | null;
  readonly network?: string | null;
  readonly tag?: string | null;
};

/**
 * Creates an entry.
 *
 * Only the chosen kind's fields are sent. `ck_whitelist_fiat` and `ck_whitelist_crypto` refuse
 * a row carrying the other kind's columns, and the DTO refuses the body before that — so a
 * mapper that helpfully sent `institutionCode: null` on a crypto entry would be a 400.
 */
export type WhitelistCreated = {
  /** The entries made, one per asset. Empty when the change was only asked for. */
  readonly entries: readonly WhitelistEntry[];
  /** One approval request per asset, when a second person has to approve. */
  readonly requestIds: readonly string[];
};

export async function createWhitelistEntry(input: NewWhitelistEntry): Promise<WhitelistCreated> {
  const common = {
    ...(input.reason ? { reason: input.reason } : {}),
    customerId: input.customerId,
    entryType: TO_API[input.entryType],
    label: input.label,
    currencies: input.currencies,
    ...(input.sharedAccountReason ? { sharedAccountReason: input.sharedAccountReason } : {}),
    ...(input.note ? { note: input.note } : {}),
  };

  const body =
    input.entryType === 'BANK'
      ? {
          ...common,
          ...(input.accountName ? { accountName: input.accountName } : {}),
          ...(input.institutionCode ? { institutionCode: input.institutionCode } : {}),
          ...(input.accountNumber ? { accountNumber: input.accountNumber } : {}),
        }
      : {
          ...common,
          ...(input.address ? { address: input.address } : {}),
          ...(input.network ? { network: input.network } : {}),
          ...(input.tag ? { memoTag: input.tag } : {}),
        };

  return fromCreated(
    await api.post<{ entries: readonly ApiWhitelistEntry[]; requestIds: readonly string[] }>(
      '/api/v1/whitelist',
      body,
    ),
  );
}

function fromCreated(made: {
  entries: readonly ApiWhitelistEntry[];
  requestIds: readonly string[];
}): WhitelistCreated {
  return { entries: made.entries.map(toEntry), requestIds: made.requestIds };
}

/** Another customer that already uses an account. */
export type AccountUser = {
  readonly customerId: string;
  readonly customerName: string;
  readonly customerStatus: string;
  /** The label of that customer's entry. */
  readonly label: string;
};

/**
 * Who else already uses this account? Asked before adding it. When anyone does, the person adding
 * must confirm and give a reason (`sharedAccountReason`), which is stored and audited.
 */
export async function checkWhitelistAccount(
  input: Omit<
    NewWhitelistEntry,
    'label' | 'currencies' | 'note' | 'reason' | 'sharedAccountReason'
  >,
): Promise<readonly AccountUser[]> {
  const bank = input.entryType === 'BANK';
  const r = await api.post<{ customers: readonly AccountUser[] }>(
    '/api/v1/whitelist/check-account',
    {
      customerId: input.customerId,
      entryType: TO_API[input.entryType],
      ...(bank
        ? {
            ...(input.institutionCode ? { institutionCode: input.institutionCode } : {}),
            ...(input.accountNumber ? { accountNumber: input.accountNumber } : {}),
          }
        : {
            ...(input.address ? { address: input.address } : {}),
            ...(input.network ? { network: input.network } : {}),
            ...(input.tag ? { memoTag: input.tag } : {}),
          }),
    },
  );
  return r.customers;
}

/** The customer's entries for this entry's account, one per asset, active or switched off. */
export async function listAccountAssets(entryId: string): Promise<readonly WhitelistEntry[]> {
  const rows = await api.get<readonly ApiWhitelistEntry[]>(`/api/v1/whitelist/${entryId}/assets`);
  return rows.map(toEntry);
}

/** Adds assets to an existing account: a new entry for each. */
export async function addWhitelistAssets(
  entryId: string,
  input: {
    readonly currencies: readonly string[];
    readonly reason?: string | undefined;
    readonly sharedAccountReason?: string | undefined;
  },
): Promise<WhitelistCreated> {
  return fromCreated(
    await api.post<{ entries: readonly ApiWhitelistEntry[]; requestIds: readonly string[] }>(
      `/api/v1/whitelist/${entryId}/assets`,
      {
        currencies: input.currencies,
        ...(input.reason ? { reason: input.reason } : {}),
        ...(input.sharedAccountReason ? { sharedAccountReason: input.sharedAccountReason } : {}),
      },
    ),
  );
}

/**
 * What may change: the label, the note, and whether the entry is used.
 *
 * The type and the account details are absent because they are frozen: changing an account is
 * adding a different one, which is a new entry and a disable of this one — and it keeps the
 * history of what used to belong to the customer.
 */
export type WhitelistChanges = {
  readonly label?: string;
  readonly note?: string | null;
  readonly status?: WhitelistStatus;
  /** Why — used only when a second person has to approve the change. */
  readonly reason?: string;
  /** Required when switching an entry back on for an account another customer now uses. */
  readonly sharedAccountReason?: string;
};

/** Changes an entry, or asks for the change (the answer is then the request). */
export async function updateWhitelistEntry(
  entryId: string,
  changes: WhitelistChanges,
): Promise<WhitelistEntry | RequestOpened> {
  const made = await api.patch<ApiWhitelistEntry | RequestOpened>(
    `/api/v1/whitelist/${entryId}`,
    changes,
  );
  return isRequested(made) ? made : toEntry(made);
}

/** The fields that differ between the form's values and the entry it was opened on. */
export function whitelistDiff(
  before: WhitelistEntry,
  after: { readonly label: string; readonly note: string | null },
): WhitelistChanges {
  const changes: Record<string, unknown> = {};
  if (after.label !== before.label) changes['label'] = after.label;
  if ((after.note ?? '') !== (before.note ?? '')) changes['note'] = after.note;
  return changes as WhitelistChanges;
}
