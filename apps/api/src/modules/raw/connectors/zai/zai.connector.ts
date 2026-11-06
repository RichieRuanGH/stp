import { createHash } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { ZAI_CHANNEL, ZAI_WEBHOOK_SOURCE } from '@stp/shared';
import { verifyZaiWebhook } from '@stp/zai-client';
import { APP_CONFIG, type AppConfig } from '../../../../config/app-config';
import type { AuthResult, ChannelConnector, WebhookRequest } from '../../channel-connector';
import { optional, readPath } from '../../adaptors/support/fields';
import { WEBHOOK_SECRETS, type WebhookSecretProvider } from '../../webhook-secrets';
import { ZaiAdaptor } from './zai.adaptor';

/** Zai's webhooks: signature in `Webhooks-signature`, no event id of its own. */
@Injectable()
export class ZaiConnector implements ChannelConnector {
  readonly channelCode = ZAI_CHANNEL;
  /** Zai publishes no source IPs, so the source names the mechanism, not an address. */
  readonly sourceAddress = ZAI_WEBHOOK_SOURCE;
  readonly rails = ['FIAT'] as const;

  private readonly toleranceSeconds: number;

  constructor(
    readonly adaptor: ZaiAdaptor,
    @Inject(WEBHOOK_SECRETS) private readonly secrets: WebhookSecretProvider,
    @Inject(APP_CONFIG) config: Pick<AppConfig, 'webhooks'>,
  ) {
    this.toleranceSeconds = config.webhooks.toleranceSeconds;
  }

  authenticate(req: WebhookRequest): AuthResult {
    const keys = this.secrets.secretsFor(this.channelCode);
    if (keys.length === 0) return { ok: false, reason: 'NOT_CONFIGURED' };

    const verdict = verifyZaiWebhook({
      secrets: keys,
      header: req.headers['webhooks-signature'],
      rawBody: req.rawBody,
      receivedAt: req.receivedAt,
      toleranceSeconds: this.toleranceSeconds,
    });
    return verdict.ok ? { ok: true } : { ok: false, reason: verdict.reason };
  }

  /**
   * Zai sends no event id and may deliver the same event several times over 24 hours, in any
   * order. A transaction's id and state identify the event: the same state again is the same
   * event, a new state is a new one. `updated_at` is deliberately not part of it, because a
   * retry can carry a later one.
   */
  eventId(payload: unknown, rawBody: Buffer): string {
    const id = optional(readPath(payload, ['transactions', 'id']));
    const state = optional(readPath(payload, ['transactions', 'state']));
    if (id !== null && state !== null) return `${id}:${state}`;
    return `sha256:${createHash('sha256').update(rawBody).digest('hex')}`;
  }
}
