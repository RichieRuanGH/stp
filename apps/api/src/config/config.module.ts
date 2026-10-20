import { Global, Module } from '@nestjs/common';
import { APP_CONFIG, loadConfig } from './app-config';

/**
 * Validates the environment once, at startup, and provides the result.
 *
 * Global because almost every module needs it and re-importing it everywhere adds nothing.
 * `loadConfig` runs in the factory rather than at import time, so a configuration error is a
 * failed start with a readable message instead of a module-loading crash.
 */
@Global()
@Module({
  providers: [{ provide: APP_CONFIG, useFactory: () => loadConfig() }],
  exports: [APP_CONFIG],
})
export class ConfigModule {}
