import { seg, type ZaiHttp } from '../http';
import type { ZaiBpayDetails, ZaiNppDetails, ZaiWalletAccount } from '../types';

/** Wallet accounts: where a user's balance lives. Core API. */
export class WalletAccountsApi {
  constructor(private readonly http: ZaiHttp) {}

  show(id: string): Promise<{ wallet_accounts: ZaiWalletAccount }> {
    return this.http.send({ method: 'GET', host: 'core', path: `/wallet_accounts/${seg(id)}` });
  }

  /** The owner of the wallet. */
  user(id: string): Promise<{ users: { id: string; [key: string]: unknown } }> {
    return this.http.send({
      method: 'GET',
      host: 'core',
      path: `/wallet_accounts/${seg(id)}/users`,
    });
  }

  /** The PayID and reference a payer uses to fund this wallet over NPP. */
  nppDetails(id: string): Promise<ZaiNppDetails> {
    return this.http.send({
      method: 'GET',
      host: 'core',
      path: `/wallet_accounts/${seg(id)}/npp_details`,
    });
  }

  /** The biller code and reference (CRN) a payer uses to fund this wallet over BPAY. Core API. */
  bpayDetails(id: string): Promise<ZaiBpayDetails> {
    return this.http.send({
      method: 'GET',
      host: 'core',
      path: `/wallet_accounts/${seg(id)}/bpay_details`,
    });
  }
}
