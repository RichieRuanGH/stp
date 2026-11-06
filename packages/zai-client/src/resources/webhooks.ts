import { seg, type ZaiHttp } from '../http';
import type { ZaiWebhook, ZaiWebhookInput } from '../types';

/** Zai's Webhooks API: where deliveries go and the key they are signed with. Platform API. */
export class WebhooksApi {
  constructor(private readonly http: ZaiHttp) {}

  /**
   * Sets the key Zai signs deliveries with: 32 or more printable ASCII characters. The key is
   * write-only; Zai never returns it.
   */
  setSecretKey(secretKey: string): Promise<unknown> {
    return this.http.send({
      method: 'POST',
      host: 'platform',
      path: '/webhooks/secret_key',
      body: { secret_key: secretKey },
    });
  }

  /** Zai answers a bare array or `{ webhooks: [...] }`; both are returned as an array. */
  async list(): Promise<ZaiWebhook[]> {
    const body = await this.http.send<unknown>({
      method: 'GET',
      host: 'platform',
      path: '/webhooks',
    });
    if (Array.isArray(body)) return body as ZaiWebhook[];
    const nested =
      body && typeof body === 'object'
        ? ((body as Record<string, unknown>)['webhooks'] ??
          (body as Record<string, unknown>)['data'])
        : undefined;
    return Array.isArray(nested) ? (nested as ZaiWebhook[]) : [];
  }

  create(input: ZaiWebhookInput): Promise<ZaiWebhook> {
    return this.http.send({ method: 'POST', host: 'platform', path: '/webhooks', body: input });
  }

  update(id: string, input: Partial<ZaiWebhookInput>): Promise<ZaiWebhook> {
    return this.http.send({
      method: 'PATCH',
      host: 'platform',
      path: `/webhooks/${seg(id)}`,
      body: input,
    });
  }

  /** Creates the webhook for `objectType`, or updates the one that already exists. */
  async upsert(input: ZaiWebhookInput): Promise<ZaiWebhook> {
    const existing = (await this.list()).find((w) => w.object_type === input.object_type);
    return existing ? this.update(existing.id, input) : this.create(input);
  }
}
