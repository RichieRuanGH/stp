import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
} from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { ApiErrors, SIGNED_IN_ERRORS, VALIDATION_ERROR } from '../../common/http/api-docs';
import type { ActiveSession } from '../auth/auth.service';
import { CurrentSession } from '../auth/current-session.decorator';
import { RequirePermission } from '../auth/permissions.guard';
import { actorOf } from '../customers/customers.controller';
import { AddZaiCredentialDto } from './zai-credential.dto';
import {
  ZaiCredentialCheckResponse,
  ZaiCredentialListResponse,
  ZaiCredentialResponse,
} from './zai-credential.response';
import { ZaiCredentialService } from './zai-credential.service';

/**
 * The Zai credentials: a list that credentials are added to, never replaced in, with one switched
 * on at a time.
 *
 * `CHANNEL_MANAGE` for everything — an administrator's page. No answer ever contains a client id,
 * a client secret or a scope, and every one is marked `no-store`.
 */
@ApiTags('Zai credentials')
@Controller('api/v1/zai/credentials')
export class ZaiCredentialsController {
  constructor(private readonly credentials: ZaiCredentialService) {}

  @Get()
  @RequirePermission('CHANNEL_MANAGE')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'listZaiCredentials',
    summary: 'List the Zai credentials',
    description:
      'Requires `CHANNEL_MANAGE`. The one in use first, then newest first, and where the system ' +
      'gets its Zai credentials from right now. The client id, secret and scope are never ' +
      'returned, not even masked.',
  })
  @ApiOkResponse({ type: ZaiCredentialListResponse })
  @ApiErrors({ ...SIGNED_IN_ERRORS })
  list() {
    return this.credentials.list();
  }

  @Post()
  @RequirePermission('CHANNEL_MANAGE')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'addZaiCredential',
    summary: 'Add a Zai credential',
    description:
      'Requires `CHANNEL_MANAGE`. Adds to the list; nothing is replaced. The client id, secret and ' +
      'scope are sealed (AES-256-GCM) before storage and never returned. The addresses are the ' +
      'ones typed in; `environment` is only a label. It is switched off unless `enable` is true, ' +
      'which also switches off the one in use. Audited (`RECORD_CREATED`, `SECRET_ROTATED`, and ' +
      '`ZAI_CREDENTIAL_ENABLED` when enabled), in the same transaction.',
  })
  @ApiCreatedResponse({ type: ZaiCredentialResponse })
  @ApiErrors({
    ...VALIDATION_ERROR,
    ...SIGNED_IN_ERRORS,
    409: '`DUPLICATE_ZAI_CREDENTIAL_NAME`: the name is already used (ignoring case).',
    503: '`SECRET_KEY_NOT_CONFIGURED`: the server has no `SECRET_BOX_KEY`.',
  })
  add(
    @Body() body: AddZaiCredentialDto,
    @CurrentSession() session: ActiveSession,
    @Req() req: Request,
  ) {
    return this.credentials.add(body, actorOf(session, req));
  }

  @Post(':id/enable')
  @HttpCode(200)
  @RequirePermission('CHANNEL_MANAGE')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'enableZaiCredential',
    summary: 'Use this Zai credential',
    description:
      'Requires `CHANNEL_MANAGE`. Makes it the one the system uses; the one that was in use is ' +
      'switched off in the same transaction, so exactly one is on. Takes effect on the next Zai ' +
      'call. Switching on the one already in use changes nothing. Audited (`ZAI_CREDENTIAL_ENABLED`).',
  })
  @ApiOkResponse({ type: ZaiCredentialListResponse })
  @ApiErrors({
    ...VALIDATION_ERROR,
    ...SIGNED_IN_ERRORS,
    404: '`ZAI_CREDENTIAL_NOT_FOUND`.',
  })
  enable(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentSession() session: ActiveSession,
    @Req() req: Request,
  ) {
    return this.credentials.enable(id, actorOf(session, req));
  }

  @Delete(':id')
  @HttpCode(200)
  @RequirePermission('CHANNEL_MANAGE')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'deleteZaiCredential',
    summary: 'Delete a Zai credential',
    description:
      'Requires `CHANNEL_MANAGE`. Removes the credential for good. A stored credential cannot be ' +
      'edited, so this is how a wrong one is corrected: delete it and add it again. It may be the ' +
      'one in use; the system then has no credential and Zai cannot be connected until another is ' +
      'switched on. Answers with the whole list. Audited (`RECORD_DELETED`, with what was deleted ' +
      'and whether it was in use, never a secret).',
  })
  @ApiOkResponse({ type: ZaiCredentialListResponse })
  @ApiErrors({
    ...VALIDATION_ERROR,
    ...SIGNED_IN_ERRORS,
    404: '`ZAI_CREDENTIAL_NOT_FOUND`.',
  })
  remove(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentSession() session: ActiveSession,
    @Req() req: Request,
  ) {
    return this.credentials.remove(id, actorOf(session, req));
  }

  @Post(':id/test')
  @HttpCode(200)
  @RequirePermission('CHANNEL_MANAGE')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'testZaiCredential',
    summary: 'Test the connection to Zai with this credential',
    description:
      'Requires `CHANNEL_MANAGE`. Two checks, whether or not the credential is the one in use: ' +
      "Zai's health check (`GET /status` on the authentication host, the origin of the token " +
      'endpoint; no credential needed) and a token request (proves the client id, secret and ' +
      'scope). `service` and `credentials` report each; if the service cannot be reached the ' +
      'token request is skipped (`ran: false`). Moves nothing. Always 200: a failure is ' +
      '`ok: false` with a reason, and the token is never returned. Audited (`ZAI_CALLED`).',
  })
  @ApiOkResponse({ type: ZaiCredentialCheckResponse })
  @ApiErrors({
    ...VALIDATION_ERROR,
    ...SIGNED_IN_ERRORS,
    404: '`ZAI_CREDENTIAL_NOT_FOUND`.',
  })
  test(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentSession() session: ActiveSession,
    @Req() req: Request,
  ) {
    return this.credentials.test(id, actorOf(session, req));
  }
}
