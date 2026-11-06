import { Logger, ValidationPipe } from '@nestjs/common';
import { NestFactory, Reflector } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import { AppModule } from './app.module';
import { ApiExceptionFilter } from './common/http/api-exception.filter';
import { mountApiDocs } from './common/http/openapi';
import { APP_CONFIG, type AppConfig } from './config/app-config';
import { AuthService } from './modules/auth/auth.service';
import { PermissionsGuard } from './modules/auth/permissions.guard';
import { SessionGuard } from './modules/auth/session.guard';
import { DATABASE, type Database } from './common/db/db';
import { AuditService } from './common/audit/audit.service';

/** Where provider webhooks arrive; the raw body parser is limited to it. */
const WEBHOOK_PATH_PREFIX = '/api/v1/webhooks/';

/**
 * Applies everything that must hold for EVERY route, in one place.
 *
 * Exported so the integration tests build the same application the server runs. A test that
 * configured its own pipes and guards would be testing an app nobody deploys — and the guards
 * are precisely what has to be right.
 */
export function configureApp(app: Awaited<ReturnType<typeof NestFactory.create>>): void {
  const config = app.get<AppConfig>(APP_CONFIG);
  const reflector = app.get(Reflector);

  app.use(cookieParser());

  /**
   * A webhook's signature covers the exact bytes received, and it must be checked BEFORE the body
   * is interpreted. Nest's own JSON parser does neither: it parses first, rejects bad JSON with a
   * 400 before any guard or controller runs, and keeps the raw bytes only for JSON content types.
   *
   * So the webhook path gets a raw parser registered ahead of it, whatever the content type.
   * `req.body` is then a Buffer there, and Nest's JSON parser skips a request that is already
   * parsed. Every other route is untouched.
   */
  (app as NestExpressApplication).useBodyParser('raw', {
    type: (req) =>
      ((req as { originalUrl?: string }).originalUrl ?? req.url ?? '').startsWith(
        WEBHOOK_PATH_PREFIX,
      ),
    limit: '1mb',
  });

  app.useGlobalPipes(
    new ValidationPipe({
      // Strips undeclared properties and then refuses them: a filter the operator set and the
      // server silently dropped is worse than an error, because the result looks right.
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );

  app.useGlobalFilters(new ApiExceptionFilter());

  /**
   * Order matters: the session is established before the permission is checked, because the
   * permission check reads the session.
   */
  app.useGlobalGuards(
    new SessionGuard(reflector, app.get(AuthService), config),
    new PermissionsGuard(reflector, app.get<Database>(DATABASE), app.get(AuditService)),
  );

  /**
   * Without this, `DatabaseLifecycle.onApplicationShutdown` is never called.
   *
   * Nest does not listen for SIGTERM unless asked, so the lifecycle hook that closes the
   * connection pool was dead code: on a deploy the process was killed with transactions in
   * flight and connections still held, and PostgreSQL only noticed when they timed out.
   */
  app.enableShutdownHooks();

  app.enableCors({
    // One origin, not a wildcard: a wildcard is not allowed with credentials, and the session
    // cookie is the credential.
    origin: config.corsOrigin,
    credentials: true,
    /**
     * Every header the console sends on a cross-origin request has to be listed here, or the
     * browser refuses the request at preflight and our code never runs. The failure is
     * invisible to anything that does not speak CORS — supertest ignores it entirely — and it
     * reaches the operator as "cannot reach the server", which is true and useless.
     *
     * `idempotency-key` was added to the console and omitted here, and manual entry was dead
     * until a real browser tried it. Adding a header on the console side means adding it here.
     */
    allowedHeaders: ['content-type', 'x-requested-with', 'x-request-id', 'idempotency-key'],
  });

  // `/api/docs` and `/api/docs-json`, outside production unless configured otherwise. Built
  // here, after the guards, from the same app the server runs.
  mountApiDocs(app, config);
}

/**
 * Says why the process is dying, before it does.
 *
 * Node ends the process on an unhandled rejection or an uncaught exception, and that is the
 * right answer — the program is in a state nobody reasoned about. What is not acceptable is
 * dying silently: without this, a deploy that keeps restarting leaves nothing in the logs
 * explaining what it keeps dying of.
 *
 * The process is not kept alive afterwards. "Log it and carry on" is how a service runs for
 * days with a corrupted in-memory state, handing out wrong answers.
 */
function logFatalsBeforeExiting(): void {
  const log = new Logger('Process');
  process.on('unhandledRejection', (reason) => {
    log.error({ reason }, 'unhandled promise rejection — exiting');
    process.exit(1);
  });
  process.on('uncaughtException', (err) => {
    log.error({ err }, 'uncaught exception — exiting');
    process.exit(1);
  });
}

async function bootstrap(): Promise<void> {
  logFatalsBeforeExiting();
  const app = await NestFactory.create(AppModule);
  configureApp(app);
  const config = app.get<AppConfig>(APP_CONFIG);
  await app.listen(config.port);
  console.log(
    `STP API listening on http://localhost:${config.port} (${config.nodeEnv}), ` +
      `match engine ${config.matchEngineEnabled ? 'scheduled every 5 minutes' : 'off'}`,
  );
}

if (require.main === module) {
  // `--seed-demo` fills a development database with sample data through the real services.
  // Same entry point as the server so there is one build and one way to construct the app.
  const writeAt = process.argv.indexOf('--write-openapi');
  if (process.argv.includes('--seed-demo')) {
    void import('./scripts/seed-demo').then((m) => m.seedDemo());
  } else if (process.argv.includes('--create-admin')) {
    // Creates an administrator; the password is typed at a hidden prompt. See scripts/create-admin.
    void import('./scripts/create-admin')
      .then((m) => m.createAdmin())
      .catch((e: unknown) => {
        console.error(`error: ${e instanceof Error ? e.message : 'failed'}`);
        process.exitCode = 1;
      });
  } else if (process.argv.includes('--set-approval-mode')) {
    // Switches kinds of change between log-only and dual approval; see scripts/set-approval-mode.
    void import('./scripts/set-approval-mode')
      .then((m) => m.setApprovalMode())
      .catch((e: unknown) => {
        console.error(`error: ${e instanceof Error ? e.message : 'failed'}`);
        process.exitCode = 1;
      });
  } else if (process.argv.includes('--retire-waiting-demo')) {
    // Fails/closes what --seed-waiting-demo made; see scripts/retire-waiting-demo.
    void import('./scripts/retire-waiting-demo')
      .then((m) => m.retireWaitingDemo())
      .catch((e: unknown) => {
        console.error(`error: ${e instanceof Error ? e.message : 'failed'}`);
        process.exitCode = 1;
      });
  } else if (process.argv.includes('--seed-waiting-demo')) {
    // One deposit in each Waiting Confirm situation, with the RooRooEx client stood in for by the
    // mock; see scripts/seed-waiting-demo.
    void import('./scripts/seed-waiting-demo')
      .then((m) => m.seedWaitingDemo())
      .catch((e: unknown) => {
        console.error(`error: ${e instanceof Error ? e.message : 'failed'}`);
        process.exitCode = 1;
      });
  } else if (process.argv.includes('--retire-demo-data')) {
    // Closes the sample customers and disables their whitelist entries; see scripts/retire-demo-data.
    void import('./scripts/retire-demo-data')
      .then((m) => m.retireDemoData())
      .catch((e: unknown) => {
        console.error(`error: ${e instanceof Error ? e.message : 'failed'}`);
        process.exitCode = 1;
      });
  } else if (process.argv.includes('--check-rooroo-login')) {
    // Signs in to Integral with the saved connection and reports; see scripts/check-rooroo-login.
    void import('./scripts/check-rooroo-login').then((m) => m.checkRooRooLogin());
  } else if (writeAt !== -1) {
    // `--write-openapi <file> [<file>...]`: the OpenAPI document as files, from the built app.
    // The format follows the extension: `.json`, or `.yaml` / `.yml`.
    const outFiles = process.argv.slice(writeAt + 1);
    if (outFiles.length === 0) throw new Error('--write-openapi needs at least one file path');
    void import('./scripts/write-openapi').then((m) => m.writeOpenApi(outFiles));
  } else {
    void bootstrap();
  }
}
