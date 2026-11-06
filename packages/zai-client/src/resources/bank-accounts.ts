import { seg, type ZaiHttp } from '../http';
import type { ZaiBankAccountInput } from '../types';

type BankAccountEnvelope = { bank_accounts: { id: string; [key: string]: unknown } };

/** Bank accounts a user pays out to (or, for direct debit, pays from). Core API. */
export class BankAccountsApi {
  constructor(private readonly http: ZaiHttp) {}

  create(input: ZaiBankAccountInput): Promise<BankAccountEnvelope> {
    return this.http.send({ method: 'POST', host: 'core', path: '/bank_accounts', body: input });
  }

  show(id: string): Promise<BankAccountEnvelope> {
    return this.http.send({ method: 'GET', host: 'core', path: `/bank_accounts/${seg(id)}` });
  }

  /** Removes the account's details from Zai. */
  redact(id: string): Promise<unknown> {
    return this.http.send({ method: 'DELETE', host: 'core', path: `/bank_accounts/${seg(id)}` });
  }

  /** Bank accounts of a user. */
  forUser(userId: string): Promise<BankAccountEnvelope> {
    return this.http.send({
      method: 'GET',
      host: 'core',
      path: `/users/${seg(userId)}/bank_accounts`,
    });
  }
}
