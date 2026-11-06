import { seg, type ZaiHttp } from '../http';
import type { ZaiListMeta, ZaiPaging, ZaiUser, ZaiUserInput, ZaiWalletAccount } from '../types';

/** Users: the people and companies that hold wallets on Zai. Core API. */
export class UsersApi {
  constructor(private readonly http: ZaiHttp) {}

  create(input: ZaiUserInput & { readonly id: string }): Promise<{ users: ZaiUser }> {
    return this.http.send({ method: 'POST', host: 'core', path: '/users', body: input });
  }

  show(id: string): Promise<{ users: ZaiUser }> {
    return this.http.send({ method: 'GET', host: 'core', path: `/users/${seg(id)}` });
  }

  update(id: string, input: ZaiUserInput): Promise<{ users: ZaiUser }> {
    return this.http.send({
      method: 'PATCH',
      host: 'core',
      path: `/users/${seg(id)}`,
      body: input,
    });
  }

  list(paging: ZaiPaging = {}): Promise<{ users: ZaiUser[]; meta?: ZaiListMeta }> {
    return this.http.send({ method: 'GET', host: 'core', path: '/users', query: { ...paging } });
  }

  /** The wallet accounts of a user. A user normally has one. */
  walletAccounts(
    userId: string,
  ): Promise<{ wallet_accounts: ZaiWalletAccount | ZaiWalletAccount[] }> {
    return this.http.send({
      method: 'GET',
      host: 'core',
      path: `/users/${seg(userId)}/wallet_accounts`,
    });
  }

  /** Pre-live only: marks a user's identity as verified, so a sandbox wallet can transact. */
  verifyIdentityPrelive(id: string): Promise<{ users: ZaiUser }> {
    return this.http.send({
      method: 'PATCH',
      host: 'core',
      path: `/users/${seg(id)}`,
      query: { type: 'identity_verified' },
    });
  }
}
