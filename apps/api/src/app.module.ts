import { Module, type MiddlewareConsumer, type NestModule } from '@nestjs/common';
import { ScheduleModule } from '@nestjs/schedule';
import { AuditModule } from './common/audit/audit.module';
import { DbModule } from './common/db/db.module';
import { HealthController } from './common/http/health.controller';
import { RequestIdMiddleware } from './common/http/request-id.middleware';
import { RequestLogMiddleware } from './common/http/request-log.middleware';
import { ConfigModule } from './config/config.module';
import { AuthModule } from './modules/auth/auth.module';
import { CustomersModule } from './modules/customers/customers.module';
import { DepositsModule } from './modules/deposits/deposits.module';
import { HistoryEventsModule } from './modules/history-events/history-events.module';
import { IamModule } from './modules/iam/iam.module';
import { RawModule } from './modules/raw/raw.module';
import { RiskReviewModule } from './modules/risk-review/risk-review.module';
import { StpModule } from './modules/stp/stp.module';
import { WebhooksModule } from './modules/webhooks/webhooks.module';
import { WithdrawalsModule } from './modules/withdrawals/withdrawals.module';
import { ZaiModule } from './modules/zai/zai.module';
import { PlaygroundModule } from './modules/zai-playground/playground.module';

/**
 * The application graph.
 *
 * The guards are registered in `main.ts` rather than here, because they are
 * application-wide: `CLAUDE.md` requires every endpoint except login and health to carry the
 * session guard, and a guard listed per module is a guard a new module can forget.
 */
@Module({
  imports: [
    // Registers the cron runner. Whether the match engine actually runs is a config flag, so
    // a test does not race the engine for its own deposits.
    ScheduleModule.forRoot(),
    ConfigModule,
    DbModule,
    AuditModule,
    AuthModule,
    RawModule,
    WebhooksModule,
    ZaiModule,
    PlaygroundModule,
    StpModule,
    DepositsModule,
    WithdrawalsModule,
    CustomersModule,
    HistoryEventsModule,
    IamModule,
    RiskReviewModule,
  ],
  controllers: [HealthController],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    // Order matters: the log line needs the id, so the id is assigned first.
    consumer.apply(RequestIdMiddleware, RequestLogMiddleware).forRoutes('*path');
  }
}
