import { Inject, Injectable } from '@nestjs/common';
import { APP_CONFIG, webhookSecretsFor, type AppConfig } from '../../config/app-config';

/** Injection token for the provider of webhook signing keys. */
export const WEBHOOK_SECRETS = 'WEBHOOK_SECRETS';

/**
 * Where a channel's webhook signing keys come from.
 *
 * An interface, not an environment lookup, because the keys will move into the database (sealed
 * with `SECRET_BOX_KEY`, with a current and a previous key while one is rotated out). The
 * connectors depend on this and not on where the keys live, so that move touches one class.
 */
export interface WebhookSecretProvider {
  /**
   * The keys a request may have been signed with, current first. Empty means the channel has no
   * key and must refuse webhooks rather than accept unsigned ones.
   */
  secretsFor(channelCode: string): readonly string[];
}

/**
 * First implementation: keys from the environment, by channel code, with no per-channel code
 * (`WEBHOOK_SECRET_<CODE>`, else the shared `WEBHOOK_SECRET`; `ZAI_WEBHOOK_SECRET` for Zai).
 */
@Injectable()
export class EnvWebhookSecretProvider implements WebhookSecretProvider {
  constructor(@Inject(APP_CONFIG) private readonly config: Pick<AppConfig, 'webhooks'>) {}

  secretsFor(channelCode: string): readonly string[] {
    return webhookSecretsFor(this.config.webhooks, channelCode);
  }
}
