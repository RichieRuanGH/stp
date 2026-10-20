import { Module } from '@nestjs/common';
import { MockRooRooExClient, type RooRooExClient } from '@stp/rooroo-ex-client';
import { APP_CONFIG, type AppConfig } from '../../config/app-config';
import { ConfiguredRooRooExClient } from './configured-client';
import { RooRooExternalIdController } from './rooroo-external-id.controller';
import { ROOROO_EX_CLIENT } from './rooroo-ex.token';
import { RooRooConnectionController } from './rooroo-connection.controller';
import { RooRooConnectionService } from './rooroo-connection.service';
import { RooRooLoginCheckService } from './rooroo-login-check.service';
import { RooRooSessionStore } from './rooroo-session.store';

// Re-exported so the many `from '../rooroo-ex/rooroo-ex.module'` imports keep working; the token
// itself lives in its own file because a controller of this module needs it and must not import
// the module that declares it.
export { ROOROO_EX_CLIENT } from './rooroo-ex.token';

/**
 * RooRooEx (Integral), as the rest of the API sees it: a `RooRooExClient` with `deposit` and
 * `withdraw`, nothing more — plus the page that sets up the connection it uses.
 *
 * Thin on purpose. Everything about Integral — URLs, sign-in, OTP, tokens, payloads — lives in
 * `packages/rooroo-ex-client`, which knows nothing of NestJS or the database. This module picks
 * the implementation by configuration (`ROOROO_EX_MODE`) and, in `http` mode, feeds it the
 * connection saved on the console.
 */
@Module({
  controllers: [RooRooConnectionController, RooRooExternalIdController],
  providers: [
    RooRooConnectionService,
    RooRooSessionStore,
    RooRooLoginCheckService,
    {
      // The real client, built from the saved connection. Also what the login check uses, in any
      // mode, so the check and the credits share one session and one authenticator.
      provide: ConfiguredRooRooExClient,
      inject: [APP_CONFIG, RooRooConnectionService, RooRooSessionStore],
      useFactory: (
        config: AppConfig,
        connections: RooRooConnectionService,
        sessions: RooRooSessionStore,
      ) => new ConfiguredRooRooExClient(connections, sessions, config.roorooEx.timeoutMs),
    },
    {
      provide: ROOROO_EX_CLIENT,
      inject: [APP_CONFIG, ConfiguredRooRooExClient],
      useFactory: (config: AppConfig, configured: ConfiguredRooRooExClient): RooRooExClient => {
        const c = config.roorooEx;
        return c.mode === 'mock' ? new MockRooRooExClient(() => c.mockScenario) : configured;
      },
    },
  ],
  exports: [ROOROO_EX_CLIENT, RooRooConnectionService, RooRooLoginCheckService],
})
export class RooRooExModule {}
