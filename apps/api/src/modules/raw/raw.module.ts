import { Module } from '@nestjs/common';
import { CHANNEL_ADAPTORS } from './channel-adaptor';
import { ChannelCatalogCheck } from './channel-catalog';
import { CHANNEL_CONNECTORS, ConnectorRegistry, type ChannelConnector } from './channel-connector';
import { REGISTERED_CHANNELS } from './connectors';
import { IntakeService } from './intake.service';
import { RawMessageService } from './raw-message.service';
import { EnvWebhookSecretProvider, WEBHOOK_SECRETS } from './webhook-secrets';

/**
 * The raw intake layer: original → unified → central transaction table.
 *
 * The only registration is `REGISTERED_CHANNELS` (`connectors/index.ts`): a channel is one
 * connector (authentication, event id and adaptor together) and one line in that list. `CHANNEL_ADAPTORS`, which
 * `IntakeService` takes, is derived from it, so an adaptor cannot be registered without its
 * authentication.
 */
@Module({
  providers: [
    ...REGISTERED_CHANNELS.flatMap((c) => [c.adaptor, c.connector]),
    { provide: WEBHOOK_SECRETS, useClass: EnvWebhookSecretProvider },
    {
      provide: CHANNEL_CONNECTORS,
      useFactory: (...connectors: ChannelConnector[]): readonly ChannelConnector[] => connectors,
      inject: REGISTERED_CHANNELS.map((c) => c.connector),
    },
    {
      provide: ConnectorRegistry,
      useFactory: (connectors: readonly ChannelConnector[]) => new ConnectorRegistry(connectors),
      inject: [CHANNEL_CONNECTORS],
    },
    {
      provide: CHANNEL_ADAPTORS,
      useFactory: (registry: ConnectorRegistry) => registry.adaptors(),
      inject: [ConnectorRegistry],
    },
    ChannelCatalogCheck,
    RawMessageService,
    IntakeService,
  ],
  exports: [IntakeService, RawMessageService, ConnectorRegistry],
})
export class RawModule {}
