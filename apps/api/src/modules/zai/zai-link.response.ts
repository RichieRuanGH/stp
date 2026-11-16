export class ZaiVirtualAccountView {
  readonly id!: string;
  readonly status!: string;
  /** The BSB. Null until Zai has approved the user: nothing to pay in to before then. */
  readonly bsb!: string | null;
  readonly accountNumber!: string | null;
}

/** One customer's Zai user, as the Zai users page lists it (last values read from Zai). */
export class ZaiLinkResponse {
  readonly linkId!: string;
  readonly customerId!: string;
  readonly customerName!: string;
  readonly environment!: 'PRODUCTION' | 'PRELIVE';
  readonly zaiUserId!: string;
  /** `CREATED`: this system created the Zai user. `LINKED`: an operator claimed an existing one. */
  readonly origin!: 'CREATED' | 'LINKED';
  readonly displayName!: string | null;
  readonly verificationState!: string | null;
  readonly heldState!: boolean | null;
  /** True only for an approved user that is not on hold. */
  readonly canReceive!: boolean;
  /** Why it cannot receive, when it cannot. */
  readonly receiveBlockedReason!: string | null;
  readonly walletAccountId!: string | null;
  readonly virtualAccount!: ZaiVirtualAccountView | null;
  /** The wallet's BPAY details. Null until the user is approved (and until Zai has been read). */
  readonly bpay!: ZaiBpayView | null;
  /** The user may receive and has a wallet but no virtual account yet. */
  readonly canCreateVirtualAccount!: boolean;
  readonly stateRefreshedAt!: string | null;
  readonly createdAt!: string;
  readonly createdBy!: string | null;
}

export class ZaiLinkListResponse {
  /** False when no credential is switched on: nothing can be read from or sent to Zai. */
  readonly connected!: boolean;
  /** The environment of the credential in use. The list shows this environment's users only. */
  readonly environment!: 'PRODUCTION' | 'PRELIVE' | null;
  readonly credentialName!: string | null;
  readonly links!: ZaiLinkResponse[];
}

export class ZaiCustomerOption {
  readonly customerId!: string;
  readonly customerName!: string;
}

export class ZaiCustomerOptionsResponse {
  readonly customers!: ZaiCustomerOption[];
}

export class ZaiWalletView {
  readonly id!: string;
  readonly currency!: string | null;
  /** In cents. */
  readonly balance!: number | null;
  /** Whether this is the wallet the customer is linked through. */
  readonly linked!: boolean;
  /** The customer this wallet already belongs to, when it is claimed. */
  readonly linkedToCustomer!: string | null;
  /** Deposits that already name this wallet as the receiving account (before it was claimed). */
  readonly depositsReceived!: number;
  readonly virtualAccount!: ZaiVirtualAccountView | null;
}

export class ZaiUserFacts {
  readonly id!: string;
  readonly name!: string | null;
  readonly email!: string | null;
  readonly verificationState!: string | null;
  readonly heldState!: boolean | null;
}

/** What Zai holds about a user, for the "link existing" preview. Nothing is written. */
export class ZaiLookupResponse {
  readonly user!: ZaiUserFacts;
  readonly wallets!: ZaiWalletView[];
  readonly canReceive!: boolean;
  readonly receiveBlockedReason!: string | null;
  /** Set when the user is already linked: to whom. Linking is refused. */
  readonly alreadyLinkedTo!: { readonly customerId: string; readonly customerName: string } | null;
  /** Set when the customer already has a Zai user in this environment. Linking is refused. */
  readonly customerAlreadyLinked!: boolean;
  /** Why the virtual accounts could not be read (e.g. the feature is not enabled), if so. */
  readonly virtualAccountsNote!: string | null;
}

export class ZaiBpayView {
  readonly billerCode!: string | null;
  /** The customer reference number a payer enters. */
  readonly crn!: string | null;
}

/** The whole record, read live from Zai, for the detail drawer. */
export class ZaiLinkDetailResponse {
  readonly link!: ZaiLinkResponse;
  readonly user!: ZaiUserFacts;
  readonly wallets!: ZaiWalletView[];
  /** Null until the user is approved. */
  readonly bpay!: ZaiBpayView | null;
  readonly bpayNote!: string | null;
  readonly readAt!: string;
}
