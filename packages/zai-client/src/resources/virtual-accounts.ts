import { seg, type ZaiHttp } from '../http';
import type {
  ZaiAccepted,
  ZaiPayId,
  ZaiPayIdInput,
  ZaiVirtualAccount,
  ZaiVirtualAccountInput,
} from '../types';

/**
 * Virtual accounts (BSB + account number a payer transfers to) and the PayIDs registered on
 * them. Platform API. Creating, closing and registering are asynchronous: Zai answers 202 and
 * the account moves from `pending_activation` to `active`; follow it with `show` or webhooks.
 */
export class VirtualAccountsApi {
  constructor(private readonly http: ZaiHttp) {}

  /** One virtual account per wallet account: a second call answers 409. */
  create(walletAccountId: string, input: ZaiVirtualAccountInput = {}): Promise<ZaiVirtualAccount> {
    return this.http.send({
      method: 'POST',
      host: 'platform',
      path: `/wallet_accounts/${seg(walletAccountId)}/virtual_accounts`,
      body: input,
    });
  }

  listForWallet(
    walletAccountId: string,
  ): Promise<{ virtual_accounts: ZaiVirtualAccount[]; meta?: { total?: number } }> {
    return this.http.send({
      method: 'GET',
      host: 'platform',
      path: `/wallet_accounts/${seg(walletAccountId)}/virtual_accounts`,
    });
  }

  show(id: string): Promise<ZaiVirtualAccount> {
    return this.http.send({
      method: 'GET',
      host: 'platform',
      path: `/virtual_accounts/${seg(id)}`,
    });
  }

  /** Closes the account. Refused with 409 `has_active_payids` while a PayID is registered. */
  close(id: string): Promise<ZaiAccepted> {
    return this.http.send({
      method: 'PATCH',
      host: 'platform',
      path: `/virtual_accounts/${seg(id)}/status`,
      body: { status: 'closed' },
    });
  }

  registerPayId(virtualAccountId: string, input: ZaiPayIdInput): Promise<ZaiPayId> {
    return this.http.send({
      method: 'POST',
      host: 'platform',
      path: `/virtual_accounts/${seg(virtualAccountId)}/pay_ids`,
      body: {
        pay_id: input.pay_id,
        type: 'EMAIL',
        details: { pay_id_name: input.pay_id_name, owner_legal_name: input.owner_legal_name },
      },
    });
  }

  showPayId(id: string): Promise<ZaiPayId> {
    return this.http.send({ method: 'GET', host: 'platform', path: `/pay_ids/${seg(id)}` });
  }

  /** Only an `active` PayID can be deregistered (409 otherwise). */
  deregisterPayId(id: string): Promise<ZaiAccepted> {
    return this.http.send({
      method: 'PATCH',
      host: 'platform',
      path: `/pay_ids/${seg(id)}/status`,
      body: { status: 'deregistered' },
    });
  }
}
