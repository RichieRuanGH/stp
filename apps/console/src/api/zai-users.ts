import { api, qs } from './http';
import type { ZaiEnvironment } from './zai';

/**
 * Which Zai user belongs to which customer, and that user's pay-in accounts, as the API reports them.
 *
 * Nothing here can be paid into before Zai approves the user: until then the API sends no BSB,
 * account number or BPAY reference (they are `null`), and `canReceive` is false with the reason.
 */
export type ZaiVirtualAccount = {
  readonly id: string;
  /** `pending_activation` until Zai has set it up, then `active`. */
  readonly status: string;
  /** The BSB. Null until the user is approved. */
  readonly bsb: string | null;
  readonly accountNumber: string | null;
};

export type ZaiLink = {
  readonly linkId: string;
  readonly customerId: string;
  readonly customerName: string;
  readonly environment: ZaiEnvironment;
  readonly zaiUserId: string;
  /** `CREATED`: this system made the Zai user. `LINKED`: an existing one was claimed. */
  readonly origin: 'CREATED' | 'LINKED';
  readonly displayName: string | null;
  readonly verificationState: string | null;
  readonly heldState: boolean | null;
  readonly canReceive: boolean;
  readonly receiveBlockedReason: string | null;
  readonly walletAccountId: string | null;
  readonly virtualAccount: ZaiVirtualAccount | null;
  /** The wallet's BPAY details. Null until the user is approved and Zai has been read. */
  readonly bpay: { readonly billerCode: string | null; readonly crn: string | null } | null;
  readonly canCreateVirtualAccount: boolean;
  readonly stateRefreshedAt: string | null;
  readonly createdAt: string;
  readonly createdBy: string | null;
};

export type ZaiLinkList = {
  /** False when no credential is switched on: nothing can be read from or sent to Zai. */
  readonly connected: boolean;
  /** The environment shown: that of the credential in use. */
  readonly environment: ZaiEnvironment | null;
  readonly credentialName: string | null;
  readonly links: readonly ZaiLink[];
};

export type ZaiCustomerOption = { readonly customerId: string; readonly customerName: string };

export type ZaiUserFacts = {
  readonly id: string;
  readonly name: string | null;
  readonly email: string | null;
  readonly verificationState: string | null;
  readonly heldState: boolean | null;
};

export type ZaiWallet = {
  readonly id: string;
  readonly currency: string | null;
  /** In cents. */
  readonly balance: number | null;
  /** The wallet the customer is linked through. */
  readonly linked: boolean;
  /** The customer this wallet already belongs to, if it is claimed. */
  readonly linkedToCustomer: string | null;
  /** Deposits that already name this wallet (they arrived before it was claimed). */
  readonly depositsReceived: number;
  readonly virtualAccount: ZaiVirtualAccount | null;
};

/** What Zai holds about a user, before it is linked. */
export type ZaiLookup = {
  readonly user: ZaiUserFacts;
  readonly wallets: readonly ZaiWallet[];
  readonly canReceive: boolean;
  readonly receiveBlockedReason: string | null;
  readonly alreadyLinkedTo: { readonly customerId: string; readonly customerName: string } | null;
  readonly customerAlreadyLinked: boolean;
  readonly virtualAccountsNote: string | null;
};

export type ZaiLinkDetail = {
  readonly link: ZaiLink;
  readonly user: ZaiUserFacts;
  readonly wallets: readonly ZaiWallet[];
  /** Null until the user is approved. */
  readonly bpay: { readonly billerCode: string | null; readonly crn: string | null } | null;
  readonly bpayNote: string | null;
  readonly readAt: string;
};

export type CreateZaiUser = {
  readonly customerId: string;
  readonly email: string;
  readonly firstName: string;
  readonly lastName: string;
  readonly country?: string;
};

export type LinkZaiUser = {
  readonly customerId: string;
  readonly zaiUserId: string;
  readonly walletAccountId?: string;
};

const BASE = '/api/v1/zai/users';

export const listZaiLinks = () => api.get<ZaiLinkList>(BASE);

/** Active customers with no Zai user yet in the environment in use. */
export const listCustomersWithoutZaiUser = (search: string) =>
  api
    .get<{ customers: readonly ZaiCustomerOption[] }>(
      `${BASE}/customers${qs({ search: search || undefined })}`,
    )
    .then((r) => r.customers);

export const showZaiLink = (id: string) => api.get<ZaiLinkDetail>(`${BASE}/${id}`);

export const createZaiUser = (input: CreateZaiUser) => api.post<ZaiLink>(BASE, input);

export const lookupZaiUser = (input: { customerId: string; zaiUserId: string }) =>
  api.post<ZaiLookup>(`${BASE}/lookup`, input);

export const linkZaiUser = (input: LinkZaiUser) => api.post<ZaiLink>(`${BASE}/link`, input);

export const refreshZaiLink = (id: string) => api.post<ZaiLink>(`${BASE}/${id}/refresh`);

export const createZaiVirtualAccount = (id: string) =>
  api.post<ZaiLink>(`${BASE}/${id}/virtual-account`);

/** Forgets the link only; nothing on Zai changes. Answers with the list. */
export const unlinkZaiUser = (id: string) => api.delete<ZaiLinkList>(`${BASE}/${id}`);
