import { Controller, Get, Inject } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { sql } from 'kysely';
import { DATABASE, type Database } from '../db/db';
import { Public } from '../../modules/auth/session.guard';
import { HealthResponse, ReadinessResponse } from './health-response';

/**
 * The two checks the guide section 10 asks for.
 *
 * They answer different questions and a deployment needs both. `/healthz` says the process is
 * alive — if it stops answering, restart it. `/readyz` says it can do its job — if it fails,
 * take this instance out of rotation but do NOT restart it, because a restart will not fix a
 * database that is down and will throw away whatever work is in flight.
 *
 * Both are `@Public()`: a health check that needs a session is useless to a load balancer, and
 * neither reveals anything. `/readyz` deliberately does not say WHY it failed — the reason is
 * in the logs, where it is not also available to anyone who can reach the port.
 */
@ApiTags('Health')
@Controller()
export class HealthController {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  @Public()
  @Get('healthz')
  @ApiOperation({
    operationId: 'getHealth',
    summary: 'Process is alive',
    description: 'If this stops answering, restart the process.',
  })
  @ApiOkResponse({ type: HealthResponse })
  health(): { status: string } {
    return { status: 'ok' };
  }

  @Public()
  @Get('readyz')
  @ApiOperation({
    operationId: 'getReadiness',
    summary: 'Process can do its work',
    description:
      'Always 200. A failing database is reported in the body rather than as a 500, so a checker ' +
      'can tell "the process is broken" (restart) from "its database is" (take it out of ' +
      'rotation, do not restart). Migration currency is not checked.',
  })
  @ApiOkResponse({ type: ReadinessResponse })
  async ready(): Promise<{ status: string; database: string }> {
    try {
      await sql`select 1`.execute(this.db);
      return { status: 'ok', database: 'ok' };
    } catch {
      /**
       * 200 with a body saying not-ready, rather than a thrown error.
       *
       * The exception filter would turn a throw into 500 INTERNAL_ERROR, which reads as "this
       * process is broken" when the truth is "its database is". A checker that can tell the
       * two apart restarts the right thing.
       *
       * NOT checked: whether migrations are current. The guide asks for it, but the built
       * artefact does not carry the migration files, so it has nothing to compare the applied
       * versions against. Left out rather than faked.
       */
      return { status: 'not-ready', database: 'unreachable' };
    }
  }
}
