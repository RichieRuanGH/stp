import { ZaiTokenProvider, type FetchLike } from './auth';
import type { ZaiConfig } from './config';
import { ZaiHttp, type ZaiAnswer, type ZaiRequest } from './http';
import { fetchStatus } from './status';
import { BankAccountsApi } from './resources/bank-accounts';
import { ItemsApi } from './resources/items';
import { TransactionsApi } from './resources/transactions';
import { UsersApi } from './resources/users';
import { VirtualAccountsApi } from './resources/virtual-accounts';
import { WalletAccountsApi } from './resources/wallet-accounts';
import { WebhooksApi } from './resources/webhooks';

/**
 * The Zai API, grouped the way Zai's own reference is. Every method returns Zai's answer as
 * documented and throws `ZaiApiError` (non-2xx), `ZaiNetworkError` (no answer) or `ZaiAuthError`
 * (credentials refused). Nothing here knows about an application's database or framework.
 */
export interface ZaiClient {
  readonly users: UsersApi;
  readonly walletAccounts: WalletAccountsApi;
  readonly virtualAccounts: VirtualAccountsApi;
  readonly transactions: TransactionsApi;
  readonly bankAccounts: BankAccountsApi;
  readonly items: ItemsApi;
  readonly webhooks: WebhooksApi;
  /**
   * Any call, with its HTTP status kept. Same token, timeout and error mapping as the rest; for tools
   * (such as a test console) that need a call this client has no method for. The application's own
   * code uses the methods above.
   */
  raw<T = unknown>(request: ZaiRequest): Promise<ZaiAnswer<T>>;
  /**
   * Proves the credentials and scope work by fetching a token. Resolves to nothing; rejects with
   * `ZaiAuthError`. The token is never returned.
   */
  checkCredentials(): Promise<void>;
  /**
   * Zai's health check (`GET /status` on the auth host, no token). Resolves when it says `healthy`;
   * rejects with `ZaiNetworkError` or `ZaiApiError`. Says nothing about the credentials.
   */
  checkStatus(): Promise<void>;
}

export interface CreateZaiClientOptions {
  /** Defaults to the global `fetch`. Inject another for tests or a proxy. */
  readonly fetch?: FetchLike;
}

export function createZaiClient(
  config: ZaiConfig,
  options: CreateZaiClientOptions = {},
): ZaiClient {
  const fetchImpl: FetchLike = options.fetch ?? ((url, init) => fetch(url, init));
  const tokens = new ZaiTokenProvider(config, fetchImpl);
  const http = new ZaiHttp(config, fetchImpl, tokens);
  return {
    users: new UsersApi(http),
    walletAccounts: new WalletAccountsApi(http),
    virtualAccounts: new VirtualAccountsApi(http),
    transactions: new TransactionsApi(http),
    bankAccounts: new BankAccountsApi(http),
    items: new ItemsApi(http),
    webhooks: new WebhooksApi(http),
    raw: <T>(request: ZaiRequest) => http.sendWithStatus<T>(request),
    async checkCredentials() {
      tokens.invalidate();
      await tokens.getToken();
    },
    checkStatus: () => fetchStatus(config, fetchImpl),
  };
}
