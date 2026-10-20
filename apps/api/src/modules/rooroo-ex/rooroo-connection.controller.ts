import { Body, Controller, Get, Header, HttpCode, Post, Put, Req } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { ApiErrors, SIGNED_IN_ERRORS, VALIDATION_ERROR } from '../../common/http/api-docs';
import type { ActiveSession } from '../auth/auth.service';
import { CurrentSession } from '../auth/current-session.decorator';
import { RequirePermission } from '../auth/permissions.guard';
import { actorOf } from '../customers/customers.controller';
import { UpdateRooRooConnectionDto } from './rooroo-connection.dto';
import { RooRooConnectionResponse } from './rooroo-connection.response';
import { RooRooConnectionService } from './rooroo-connection.service';
import { RooRooLoginCheckResponse } from './rooroo-login-check.response';
import { RooRooLoginCheckService } from './rooroo-login-check.service';

/**
 * The RooRooEx (Integral) connection: account, authenticator seed and on/off.
 *
 * `CHANNEL_MANAGE` for both reading and writing — it is an administrator's page. Neither answer
 * ever contains the password or the seed, and both are marked `no-store` so no cache keeps them
 * either.
 */
@ApiTags('RooRooEx connection')
@Controller('api/v1/rooroo-ex/connection')
export class RooRooConnectionController {
  constructor(
    private readonly connection: RooRooConnectionService,
    private readonly loginCheck: RooRooLoginCheckService,
  ) {}

  @Get()
  @RequirePermission('CHANNEL_MANAGE')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'getRooRooConnection',
    summary: 'Read the RooRooEx connection',
    description:
      'Requires `CHANNEL_MANAGE`. The password and the authenticator seed are never returned, ' +
      'not even masked: only whether each is set and when it last changed.',
  })
  @ApiOkResponse({ type: RooRooConnectionResponse })
  @ApiErrors({ ...SIGNED_IN_ERRORS })
  async get() {
    return this.connection.view();
  }

  @Put()
  @RequirePermission('CHANNEL_MANAGE')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'saveRooRooConnection',
    summary: 'Set up or change the RooRooEx connection',
    description:
      'Requires `CHANNEL_MANAGE`. `password` and `totpSecret` are sent only to set or change ' +
      'them; leaving one out keeps the stored one, and the first save needs both. They are ' +
      'sealed (AES-256-GCM) before storage and never returned. Writes an audit event in the ' +
      'same transaction, plus `SECRET_ROTATED` when a secret changed.',
  })
  @ApiOkResponse({ type: RooRooConnectionResponse })
  @ApiErrors({
    ...VALIDATION_ERROR,
    ...SIGNED_IN_ERRORS,
    503: '`SECRET_KEY_NOT_CONFIGURED`: the server has no `SECRET_BOX_KEY`.',
  })
  async save(
    @Body() body: UpdateRooRooConnectionDto,
    @CurrentSession() session: ActiveSession,
    @Req() req: Request,
  ) {
    return this.connection.save(body, actorOf(session, req));
  }

  @Post('test-login')
  @HttpCode(200)
  @RequirePermission('CHANNEL_MANAGE')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'testRooRooLogin',
    summary: 'Sign in to Integral with the saved connection',
    description:
      'Requires `CHANNEL_MANAGE`. Really signs in — user and password, then the one-time code ' +
      'computed from the saved authenticator seed — and reports whether it worked. Moves no ' +
      'money, and works whatever the server mode and whether or not the connection is on. A ' +
      'success replaces the stored session token (sealed), which later calls reuse. Spends one ' +
      'OTP step, and a wrong password counts as a failed login on Integral, so run it on ' +
      'request only. Answers 200 with `ok: false` and the reason when the sign-in fails; the ' +
      'token, password and code are never in the answer. Audited as `ROOROO_CALLED`.',
  })
  @ApiOkResponse({ type: RooRooLoginCheckResponse })
  @ApiErrors({ ...SIGNED_IN_ERRORS })
  async testLogin(@CurrentSession() session: ActiveSession, @Req() req: Request) {
    return this.loginCheck.check(actorOf(session, req));
  }
}
