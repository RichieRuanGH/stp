import { Body, Controller, Get, Header, HttpCode, Post, Req } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { ApiErrors, SIGNED_IN_ERRORS, VALIDATION_ERROR } from '../../common/http/api-docs';
import type { ActiveSession } from '../auth/auth.service';
import { CurrentSession } from '../auth/current-session.decorator';
import { RequirePermission } from '../auth/permissions.guard';
import { actorOf } from '../customers/customers.controller';
import { RunPlaygroundDto } from './playground.dto';
import { PlaygroundService } from './playground.service';

/**
 * The Zai test console. `CHANNEL_MANAGE` (an administrator's page), `no-store`, pre-live only.
 * Self-contained: delete this folder and the three lines that register it to remove it.
 */
@ApiTags('Zai test console')
@Controller('api/v1/zai-playground')
export class PlaygroundController {
  constructor(private readonly playground: PlaygroundService) {}

  @Get('operations')
  @RequirePermission('CHANNEL_MANAGE')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'listZaiPlaygroundOperations',
    summary: 'The Zai calls the test console can send, and whether it may send them now',
    description:
      'Requires `CHANNEL_MANAGE`. `allowed` is true only while a pre-live credential is switched on.',
  })
  @ApiOkResponse({ description: 'The operations, with their fields.' })
  @ApiErrors({ ...SIGNED_IN_ERRORS })
  operations() {
    return this.playground.operations();
  }

  @Post('run')
  @HttpCode(200)
  @RequirePermission('CHANNEL_MANAGE')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'runZaiPlaygroundOperation',
    summary: 'Send one listed call to Zai pre-live and return what Zai answered',
    description:
      'Requires `CHANNEL_MANAGE`. Only a listed operation can be sent, with the values given. A ' +
      'refusal by Zai (4xx) comes back as a result with `ok` false, not as an error. Refused with ' +
      '409 `PLAYGROUND_PRELIVE_ONLY` unless the credential in use is a pre-live one.',
  })
  @ApiOkResponse({ description: 'The call as sent, and Zai’s status and answer.' })
  @ApiErrors({
    ...VALIDATION_ERROR,
    ...SIGNED_IN_ERRORS,
    404: '`PLAYGROUND_OPERATION_NOT_FOUND`.',
    409: '`ZAI_NOT_CONNECTED` or `PLAYGROUND_PRELIVE_ONLY`.',
    422: '`PLAYGROUND_FIELD_REQUIRED`, `PLAYGROUND_FIELD_INVALID` or `PLAYGROUND_UNKNOWN_FIELD`.',
    502: '`ZAI_UNREACHABLE` or `ZAI_AUTH_FAILED`.',
  })
  run(
    @Body() body: RunPlaygroundDto,
    @CurrentSession() session: ActiveSession,
    @Req() req: Request,
  ) {
    return this.playground.run(body.operationId, body.values, actorOf(session, req));
  }
}
