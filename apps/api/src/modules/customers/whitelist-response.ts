/**
 * A whitelist entry as the console sees one.
 *
 * Shown in full to every reader (decided 2026-10-15): an operator choosing a sender account has
 * to be able to tell two accounts apart, and a masked number invites choosing the wrong one. The
 * audit log still masks them; it is exported and widely read.
 */
export class WhitelistResponse {
  readonly entryId!: string;
  readonly customerId!: string;
  readonly customerName!: string | null;
  readonly entryType!: 'FIAT_ACCOUNT' | 'CRYPTO_ADDRESS';
  readonly label!: string;
  readonly currency!: string;
  readonly accountName!: string | null;
  /**
   * The bank or institution identifier (BSB, sort code, routing number, BIC…), normalised. Shown
   * in full: it names a bank, not an account, and an operator needs it to tell entries apart.
   */
  readonly institutionCode!: string | null;
  /** The account number at that institution, normalised. */
  readonly accountNumber!: string | null;
  readonly address!: string | null;
  readonly network!: string | null;
  readonly memoTag!: string | null;
  readonly note!: string | null;
  /**
   * Why this entry exists for an account another customer also uses; null when it is not shared.
   */
  readonly sharedAccountReason!: string | null;
  readonly status!: 'ACTIVE' | 'DISABLED';
  readonly createdAt!: string;
  readonly updatedAt!: string;
}

export interface WhitelistRow {
  readonly entry_id: string;
  readonly customer_id: string;
  readonly customer_name: string | null;
  readonly entry_type: string;
  readonly label: string;
  readonly currency: string;
  readonly account_name: string | null;
  readonly institution_code: string | null;
  readonly account_number: string | null;
  readonly address: string | null;
  readonly network: string | null;
  readonly memo_tag: string | null;
  readonly note: string | null;
  readonly shared_account_reason: string | null;
  readonly status: string;
  readonly created_at: Date;
  readonly updated_at: Date;
}

export function toWhitelistResponse(row: WhitelistRow): WhitelistResponse {
  return {
    entryId: row.entry_id,
    customerId: row.customer_id,
    customerName: row.customer_name,
    entryType: row.entry_type as WhitelistResponse['entryType'],
    label: row.label,
    currency: row.currency,
    accountName: row.account_name,
    institutionCode: row.institution_code,
    accountNumber: row.account_number,
    address: row.address,
    network: row.network,
    memoTag: row.memo_tag,
    note: row.note,
    sharedAccountReason: row.shared_account_reason,
    status: row.status as WhitelistResponse['status'],
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

/** What `POST /whitelist` and `POST /whitelist/:id/assets` answer: one entry per asset. */
export class WhitelistCreateResponse {
  /** The entries made. Empty when the change was only asked for. */
  readonly entries!: WhitelistResponse[];
  /** One approval request per asset, when a second person has to approve; empty otherwise. */
  readonly requestIds!: string[];
}

/** A customer that already uses an account. */
export class AccountUserResponse {
  readonly customerId!: string;
  readonly customerName!: string;
  readonly customerStatus!: string;
  /** The label of that customer's entry for the account. */
  readonly label!: string;
}

export class AccountUsersResponse {
  /** Other customers with an ACTIVE entry for this account. Empty when it is not shared. */
  readonly customers!: AccountUserResponse[];
}

/** One page of whitelist entries. */
export class WhitelistListResponse {
  readonly rows!: WhitelistResponse[];
  /** How many entries match the filter, across all pages. */
  readonly total!: number;
}

/** What the picker's filter dropdowns offer: values that exist on active entries. */
export class WhitelistFacetsResponse {
  readonly currencies!: string[];
  readonly networks!: string[];
  readonly institutionCodes!: string[];
}

/** How many entries there are of each kind, under the filter. */
export class WhitelistCountsResponse {
  readonly FIAT_ACCOUNT!: number;
  readonly CRYPTO_ADDRESS!: number;
}
