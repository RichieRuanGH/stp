import { seg, type ZaiHttp } from '../http';
import type { ZaiRefundInput } from '../types';

type ItemEnvelope = { items: { id: string; state?: string; [key: string]: unknown } };

/**
 * Items: a payment between a buyer and a seller. Refunds apply to an item only: Zai documents no
 * way to return a virtual-account or PayID deposit that has no item.
 */
export class ItemsApi {
  constructor(private readonly http: ZaiHttp) {}

  show(id: string): Promise<ItemEnvelope> {
    return this.http.send({ method: 'GET', host: 'core', path: `/items/${seg(id)}` });
  }

  refund(id: string, input: ZaiRefundInput = {}): Promise<ItemEnvelope> {
    return this.http.send({
      method: 'PATCH',
      host: 'core',
      path: `/items/${seg(id)}/refund`,
      body: input,
    });
  }
}
