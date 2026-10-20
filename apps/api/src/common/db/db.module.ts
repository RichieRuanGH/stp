import { Global, Module, type OnApplicationShutdown } from '@nestjs/common';
import { Inject, Injectable } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../../config/app-config';
import { createDatabase, DATABASE, type Database } from './db';

/**
 * Closes the connection pool when the process shuts down.
 *
 * Without this, a pool with open connections keeps the event loop alive and the process has to
 * be killed — and in tests it is the difference between a suite that exits and one that hangs.
 */
@Injectable()
class DatabaseLifecycle implements OnApplicationShutdown {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async onApplicationShutdown(): Promise<void> {
    await this.db.destroy();
  }
}

/** Global: one pool for the process, shared by every module. */
@Global()
@Module({
  providers: [
    {
      provide: DATABASE,
      useFactory: (config: AppConfig) => createDatabase(config),
      inject: [APP_CONFIG],
    },
    DatabaseLifecycle,
  ],
  exports: [DATABASE],
})
export class DbModule {}
