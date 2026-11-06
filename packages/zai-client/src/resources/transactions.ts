import { seg, type ZaiHttp } from '../http';
import type {
  ZaiListMeta,
  ZaiSupplementaryData,
  ZaiTransaction,
  ZaiTransactionListQuery,
} from '../types';

/** Transactions, and who paid them. */
export class TransactionsApi {
  constructor(private readonly http: ZaiHttp) {}

  show(id: string): Promise<{ transactions: ZaiTransaction }> {
    return this.http.send({ method: 'GET', host: 'core', path: `/transactions/${seg(id)}` });
  }

  list(
    query: ZaiTransactionListQuery = {},
  ): Promise<{ transactions: ZaiTransaction[]; meta?: ZaiListMeta }> {
    return this.http.send({
      method: 'GET',
      host: 'core',
      path: '/transactions',
      query: { ...query },
    });
  }

  /**
   * The payer of a reconciled NPP or direct-credit pay-in: name, BSB and account. This is the
   * only place a virtual-account deposit's sender can be read, since the webhook carries none.
   * Platform API; answers 404 "Transaction data not found" when there is none (BPAY has none).
   */
  supplementaryData(id: string): Promise<ZaiSupplementaryData> {
    return this.http.send({
      method: 'GET',
      host: 'platform',
      path: `/transactions/${seg(id)}/supplementary_data`,
    });
  }
}
