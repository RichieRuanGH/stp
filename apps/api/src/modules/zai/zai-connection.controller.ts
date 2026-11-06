import { Controller, Get, Header, HttpCode, Post } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiErrors, SIGNED_IN_ERRORS } from '../../common/http/api-docs';
import { RequirePermission } from '../auth/permissions.guard';
import { ZaiConnectionCheckResponse, ZaiConnectionStatusResponse } from './zai-connection.response';
import { ZaiConnectionService } from './zai-connection.service';

/**
 * The Zai connection, for the console's Zai configuration page. Read-only: the credentials come
 * from the server's environment and are never shown or changed here.
 */
@ApiTags('Zai connection')
@Controller('api/v1/zai/connection')
export class ZaiConnectionController {
  constructor(private readonly connection: ZaiConnectionService) {}

  @Get()
  @RequirePermission('CHANNEL_MANAGE')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'getZaiConnection',
    summary: 'Read the Zai connection',
    description:
      'Requires `CHANNEL_MANAGE`. Whether credentials are configured and which Zai addresses are ' +
      'used. Credentials and the webhook key are never returned; only whether the key is set.',
  })
  @ApiOkResponse({ type: ZaiConnectionStatusResponse })
  @ApiErrors({ ...SIGNED_IN_ERRORS })
  status() {
    return this.connection.status();
  }

  @Post('check')
  @HttpCode(200)
  @RequirePermission('CHANNEL_MANAGE')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'checkZaiConnection',
    summary: 'Fetch a token from Zai with the configured credentials',
    description:
      "Requires `CHANNEL_MANAGE`. Really calls Zai's token endpoint, so it proves the client id, " +
      'secret and scope. Always 200: a refusal is `ok: false` with a reason, and the token is ' +
      'never returned.',
  })
  @ApiOkResponse({ type: ZaiConnectionCheckResponse })
  @ApiErrors({ ...SIGNED_IN_ERRORS })
  check() {
    return this.connection.check();
  }
}
