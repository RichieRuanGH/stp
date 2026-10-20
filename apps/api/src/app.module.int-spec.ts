import { Test } from '@nestjs/testing';
import { sql } from 'kysely';
import { AppModule } from './app.module';
import { AuditService } from './common/audit/audit.service';
import { DATABASE, type Database } from './common/db/db';
import { APP_CONFIG, type AppConfig } from './config/app-config';
import { IntakeService } from './modules/raw/intake.service';
import { RawMessageService } from './modules/raw/raw-message.service';
import { MatchEngineService } from './modules/stp/match-engine.service';
import { StatusService } from './modules/stp/status.service';
import { TEST_PEPPER } from '../test/db-harness';
import { testDatabaseUrl } from '../test/load-test-env';

/**
 * The dependency graph, resolved for real.
 *
 * Decorators and provider tokens are not checked by the compiler: a missing `@Injectable`, a
 * provider absent from its module, or a token that does not match resolves to `undefined` at
 * runtime and fails on first use. This is the cheapest place to find that out.
 */
describe('AppModule', () => {
  it('resolves every provider, with the database reachable', async () => {
    process.env.DATABASE_URL = testDatabaseUrl();
    process.env.NODE_ENV = 'test';
    process.env.AUTH_PEPPER = TEST_PEPPER;

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    const app = await moduleRef.init();

    expect(app.get<AppConfig>(APP_CONFIG).nodeEnv).toBe('test');
    expect(app.get(AuditService)).toBeInstanceOf(AuditService);
    // Constructor injection: a RawMessageService with no AuditService would still construct,
    // and then fail at COMMIT on the first stored message.
    expect(app.get(RawMessageService)).toBeInstanceOf(RawMessageService);
    // IntakeService takes the adaptor list through a token, which is the wiring most likely
    // to resolve to undefined without anyone noticing until a deposit is entered.
    expect(app.get(IntakeService)).toBeInstanceOf(IntakeService);
    expect(app.get(StatusService)).toBeInstanceOf(StatusService);
    // MatchEngineService takes the Database through a token, which is the wiring most likely
    // to resolve to undefined and only fail on the first scheduled run.
    expect(app.get(MatchEngineService)).toBeInstanceOf(MatchEngineService);

    const db = app.get<Database>(DATABASE);
    const { rows } = await sql<{ one: number }>`select 1 as one`.execute(db);
    expect(rows[0]?.one).toBe(1);

    // Proves DatabaseLifecycle runs: without it the pool stays open and the suite hangs.
    await app.close();
  });
});
