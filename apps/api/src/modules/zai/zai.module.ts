import { Module } from '@nestjs/common';
import { ZaiClientSource } from './zai-client-source';
import { ZaiConnectionController } from './zai-connection.controller';
import { ZaiConnectionService } from './zai-connection.service';
import { ZaiCredentialService } from './zai-credential.service';
import { ZaiCredentialsController } from './zai-credentials.controller';
import { ZaiLinkService } from './zai-link.service';
import { ZaiLinksController } from './zai-links.controller';

export { ZaiClientSource } from './zai-client-source';

/**
 * Zai, as the rest of the API sees it: `ZaiClientSource`, which hands out the `ZaiClient` built
 * from the credential switched on in the console (else the server's `STP_ZAI_*` variables), and
 * the pages that manage those credentials.
 *
 * Thin on purpose. Everything about Zai's API — addresses, tokens, payloads, errors, webhook
 * signatures — lives in `packages/zai-client`, which knows nothing of NestJS or the database.
 * Whatever needs to call Zai injects `ZaiClientSource` and calls `current()`; nothing builds a
 * client of its own.
 */
@Module({
  controllers: [ZaiConnectionController, ZaiCredentialsController, ZaiLinksController],
  providers: [ZaiCredentialService, ZaiClientSource, ZaiConnectionService, ZaiLinkService],
  exports: [ZaiClientSource],
})
export class ZaiModule {}
