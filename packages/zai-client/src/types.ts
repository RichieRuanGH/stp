/**
 * Shapes of what Zai returns. Only fields the platform reads or sends are named; Zai sends more,
 * and the index signature keeps them reachable without a cast. Core API answers keep Zai's
 * envelope (`{ users: {...} }`, `{ wallet_accounts: {...} }`) so nothing is renamed or lost.
 */

export interface ZaiListMeta {
  readonly total?: number;
  readonly limit?: number;
  readonly offset?: number;
  readonly [key: string]: unknown;
}

export interface ZaiPaging {
  readonly limit?: number;
  readonly offset?: number;
}

// --- Core API --------------------------------------------------------------------------------

export interface ZaiUser {
  readonly id: string;
  readonly email?: string;
  readonly first_name?: string;
  readonly last_name?: string;
  readonly verification_state?: string;
  readonly held_state?: boolean;
  readonly [key: string]: unknown;
}

/** Fields of Create User / Update User. `id` is our own reference and becomes the Zai user id. */
export interface ZaiUserInput {
  readonly id?: string;
  readonly first_name?: string;
  readonly last_name?: string;
  readonly email?: string;
  readonly mobile?: string;
  readonly address_line1?: string;
  readonly address_line2?: string;
  readonly city?: string;
  readonly state?: string;
  readonly zip?: string;
  /** ISO 3166-1 alpha-3, e.g. `AUS`. */
  readonly country?: string;
  readonly dob?: string;
  readonly government_number?: string;
  readonly drivers_license_number?: string;
  readonly [key: string]: string | undefined;
}

export interface ZaiWalletAccount {
  readonly id: string;
  readonly active?: boolean;
  readonly balance?: number;
  readonly currency?: string;
  readonly [key: string]: unknown;
}

export interface ZaiNppDetails {
  readonly id?: string;
  readonly npp_details?: {
    readonly pay_id?: string;
    readonly marketplace_pay_ids?: ReadonlyArray<{
      readonly pay_id: string;
      readonly type: string;
    }>;
    readonly reference?: string;
    readonly [key: string]: unknown;
  };
  readonly [key: string]: unknown;
}

/**
 * BPAY details of a wallet, as Zai answers (checked against pre-live, 2026-11-13):
 * `{ wallet_accounts: { id, bpay_details: { biller_code, reference, amount, currency } } }`.
 */
export interface ZaiBpayDetails {
  readonly wallet_accounts?: {
    readonly id?: string;
    readonly bpay_details?: {
      readonly biller_code?: string;
      readonly reference?: string;
      readonly amount?: string;
      readonly currency?: string;
    };
  };
  readonly [key: string]: unknown;
}

export interface ZaiTransaction {
  readonly id: string;
  readonly type?: string;
  readonly type_method?: string;
  readonly state?: string;
  readonly amount?: number;
  readonly [key: string]: unknown;
}

export interface ZaiTransactionListQuery extends ZaiPaging {
  readonly item_id?: string;
  readonly transaction_type?: string;
  readonly transaction_type_method?: string;
  readonly direction?: 'credit' | 'debit';
}

export interface ZaiBankAccountInput {
  readonly user_id: string;
  readonly bank_name: string;
  readonly account_name: string;
  readonly routing_number: string;
  readonly account_number: string;
  readonly account_type: string;
  readonly holder_type: string;
  readonly country: string;
  readonly payout_currency?: string;
}

export interface ZaiRefundInput {
  /** Cents. Omitted means a full refund; a partial one needs the platform to enable it. */
  readonly refund_amount?: number;
  readonly refund_message?: string;
  /** The account to take the refund from; must already be set up in Zai. */
  readonly account_id?: string;
}

// --- Platform API ----------------------------------------------------------------------------

export type ZaiVirtualAccountStatus =
  'active' | 'pending_activation' | 'activation_failed' | 'disabled' | 'closed';

export interface ZaiVirtualAccount {
  readonly id: string;
  /** The BSB. */
  readonly routing_number: string;
  readonly account_number: string;
  readonly currency: string;
  readonly wallet_account_id: string;
  readonly user_external_id?: string;
  readonly status: ZaiVirtualAccountStatus;
  readonly account_name?: string;
  readonly aka_names?: readonly string[];
  readonly full_legal_account_name?: string;
  readonly created_at?: string;
  readonly updated_at?: string;
}

export interface ZaiVirtualAccountInput {
  /** Up to 140 characters. Used in Confirmation of Payee lookups. */
  readonly account_name?: string;
  /** Up to three aliases, each up to 140 characters. */
  readonly aka_names?: readonly string[];
}

export type ZaiPayIdStatus = 'active' | 'activation_failed' | 'pending_activation' | 'deregistered';

export interface ZaiPayId {
  readonly id: string;
  readonly pay_id: string;
  readonly type: 'EMAIL';
  readonly status: ZaiPayIdStatus;
  readonly details?: { readonly pay_id_name?: string; readonly owner_legal_name?: string };
  readonly created_at?: string;
  readonly updated_at?: string;
}

export interface ZaiPayIdInput {
  /** An email address on a domain registered with Zai, up to 256 characters. */
  readonly pay_id: string;
  readonly pay_id_name: string;
  readonly owner_legal_name: string;
}

/** Accepted-for-processing answer of a virtual account or PayID update (HTTP 202). */
export interface ZaiAccepted {
  readonly id: string;
  readonly message?: string;
  readonly links?: { readonly self?: string };
}

/**
 * Who paid a transaction. Present for reconciled NPP and direct-credit pay-ins; the webhook
 * itself carries it only for NPP by PayID. Pre-live serves NPP only.
 */
export interface ZaiSupplementaryData {
  readonly id: string;
  readonly debtor_name: string;
  readonly debtor_bsb: string;
  readonly debtor_account: string;
  readonly creditor_account: string;
  readonly creditor_name: string;
  readonly remittance_information: string;
  readonly type: string;
  readonly type_method: string;
  /** Only when `type_method` is `npp_payin`. */
  readonly npp_details?: {
    readonly pay_id?: string;
    readonly clearing_system_transaction_id?: string;
    readonly end_to_end_id?: string;
    readonly debtor_legal_name?: string;
    readonly [key: string]: unknown;
  };
  readonly links?: Readonly<Record<string, string>>;
}

export interface ZaiWebhook {
  readonly id: string;
  readonly url?: string;
  readonly description?: string;
  readonly object_type?: string;
  readonly enabled?: boolean;
  readonly [key: string]: unknown;
}

export interface ZaiWebhookInput {
  readonly url: string;
  readonly description?: string;
  readonly object_type: string;
  readonly enabled?: boolean;
}
