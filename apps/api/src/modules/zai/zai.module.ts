import { Module } from '@nestjs/common';
import { createZaiClient, type ZaiClient } from '@stp/zai-client';
import { APP_CONFIG, type AppConfig } from '../../config/app-config';
import { ZaiConnectionController } from './zai-connection.controller';
import { ZaiConnectionService } from './zai-connection.service';
import { ZAI_CLIENT } from './zai.token';

export { ZAI_CLIENT } from './zai.token';

/**
 * Zai, as the rest of the API sees it: a `ZaiClient` (or `null` when unconfigured), nothing more.
 *
 * Thin on purpose. Everything about Zai's API — addresses, tokens, payloads, errors, webhook
 * signatures — lives in `packages/zai-client`, which knows nothing of NestJS or the database. This
 * module only builds the client from configuration. Inject it with `@Inject(ZAI_CLIENT)`.
 */
@Module({
  controllers: [ZaiConnectionController],
  providers: [
    ZaiConnectionService,
    {
      provide: ZAI_CLIENT,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig): ZaiClient | null =>
        config.zai ? createZaiClient(config.zai) : null,
    },
  ],
  exports: [ZAI_CLIENT],
})
export class ZaiModule {}
