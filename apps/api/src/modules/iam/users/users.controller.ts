import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { ApiErrors, SIGNED_IN_ERRORS, VALIDATION_ERROR } from '../../../common/http/api-docs';
import { requestIdOf } from '../../../common/http/request-id.middleware';
import type { ActiveSession } from '../../auth/auth.service';
import { CurrentSession } from '../../auth/current-session.decorator';
import { RequirePermission } from '../../auth/permissions.guard';
import {
  CreateUserDto,
  GrantRoleDto,
  ListUsersQuery,
  OptionalReasonDto,
  ReasonDto,
  UpdateUserDto,
} from './user.dto';
import { RequestOpenedResponse, UserListResponse } from './user-response';
import { UsersService, type UserChange } from './users.service';

const actorOf = (session: ActiveSession, req: Request) => ({
  userId: session.user.userId,
  requestId: requestIdOf(req),
  sessionId: session.sessionId,
  clientIp: req.ip ?? null,
  userAgent: req.header('user-agent') ?? null,
});

/**
 * 202 with the request when the change was only asked for; 200 with what was made when it was
 * made (a one-time password is in there, so it is never cached).
 */
function answer(change: UserChange, res: Response) {
  if (!change.applied) {
    res.status(202);
    return { requestId: change.requestId, status: 'PENDING' as const };
  }
  res.status(200);
  const { applied: _applied, ...made } = change;
  return made;
}

/**
 * The console's users.
 *
 * Everything needs `USER_MANAGE`. Changes that need a second administrator answer with the id of
 * the request they opened (`status: PENDING`) and change nothing yet; the rest happen at once.
 */
@ApiTags('Users')
@Controller('api/v1/users')
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @Get()
  @RequirePermission('USER_MANAGE')
  @ApiOperation({
    operationId: 'listUsers',
    summary: 'List the console users',
    description: 'Requires `USER_MANAGE`. People only; the SYSTEM user is not listed.',
  })
  @ApiOkResponse({ type: UserListResponse })
  @ApiErrors({ ...VALIDATION_ERROR, ...SIGNED_IN_ERRORS })
  async list(@Query() query: ListUsersQuery) {
    return this.users.list({
      ...(query.search ? { search: query.search } : {}),
      ...(query.status ? { status: query.status } : {}),
      limit: query.limit ?? 50,
      offset: query.offset ?? 0,
    });
  }

  @Post()
  @Header('Cache-Control', 'no-store')
  @RequirePermission('USER_MANAGE')
  @ApiOperation({
    operationId: 'createUser',
    summary: 'Ask for a new user',
    description:
      'Requires `USER_MANAGE`. The email is the username: kept in lower case, unique, and fixed ' +
      'afterwards. With USER_CREATE on log only the user is made at once and the one-time ' +
      'password is in the answer, once. With dual approval (202) a request is opened and the ' +
      'approver is shown the password.',
  })
  @ApiOkResponse({ type: RequestOpenedResponse })
  @ApiErrors({ ...VALIDATION_ERROR, ...SIGNED_IN_ERRORS, 409: '`DUPLICATE_USERNAME`.' })
  async create(
    @Body() body: CreateUserDto,
    @CurrentSession() s: ActiveSession,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    return answer(await this.users.create(body, actorOf(s, req)), res);
  }

  @Patch(':userId')
  @RequirePermission('USER_MANAGE')
  @ApiOperation({
    operationId: 'updateUser',
    summary: "Change a user's name or email",
    description: 'Requires `USER_MANAGE`. Takes effect at once; logged with before and after.',
  })
  @ApiParam({ name: 'userId', format: 'uuid' })
  @ApiErrors({ ...VALIDATION_ERROR, ...SIGNED_IN_ERRORS, 404: '`USER_NOT_FOUND`.' })
  async update(
    @Param('userId', new ParseUUIDPipe()) userId: string,
    @Body() body: UpdateUserDto,
    @CurrentSession() s: ActiveSession,
    @Req() req: Request,
  ) {
    await this.users.update(userId, body, actorOf(s, req));
    return { ok: true as const };
  }

  @Post(':userId/disable')
  @HttpCode(200)
  @RequirePermission('USER_MANAGE')
  @ApiOperation({
    operationId: 'disableUser',
    summary: 'Disable a user',
    description:
      'Requires `USER_MANAGE`. At once, and their sessions end. Refused for yourself, and when it ' +
      'would leave fewer than two active administrators.',
  })
  @ApiParam({ name: 'userId', format: 'uuid' })
  @ApiErrors({
    ...SIGNED_IN_ERRORS,
    404: '`USER_NOT_FOUND`.',
    422: '`CANNOT_DISABLE_SELF` or a database rule.',
  })
  async disable(
    @Param('userId', new ParseUUIDPipe()) userId: string,
    @Body() body: OptionalReasonDto,
    @CurrentSession() s: ActiveSession,
    @Req() req: Request,
  ) {
    await this.users.disable(userId, body.reason, actorOf(s, req));
    return { ok: true as const };
  }

  @Post(':userId/reactivate')
  @RequirePermission('USER_MANAGE')
  @ApiOperation({
    operationId: 'reactivateUser',
    summary: 'Ask to bring a disabled user back',
    description:
      'Requires `USER_MANAGE`. Sets a disabled user back to active: at once, or as a USER_REACTIVATE request (202) when that is dual approval.',
  })
  @ApiParam({ name: 'userId', format: 'uuid' })
  @ApiOkResponse({ type: RequestOpenedResponse })
  @ApiErrors({ ...VALIDATION_ERROR, ...SIGNED_IN_ERRORS, 409: '`NOT_DISABLED`.' })
  async reactivate(
    @Param('userId', new ParseUUIDPipe()) userId: string,
    @Body() body: ReasonDto,
    @CurrentSession() s: ActiveSession,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    return answer(await this.users.reactivate(userId, body.reason, actorOf(s, req)), res);
  }

  @Post(':userId/roles')
  @RequirePermission('USER_MANAGE')
  @ApiOperation({
    operationId: 'grantRole',
    summary: 'Ask to give a user a role',
    description:
      'Requires `USER_MANAGE`. Gives the user a role: at once, or as a ROLE_GRANT request (202) when that is dual approval.',
  })
  @ApiParam({ name: 'userId', format: 'uuid' })
  @ApiOkResponse({ type: RequestOpenedResponse })
  @ApiErrors({ ...VALIDATION_ERROR, ...SIGNED_IN_ERRORS, 409: '`ROLE_ALREADY_HELD`.' })
  async grantRole(
    @Param('userId', new ParseUUIDPipe()) userId: string,
    @Body() body: GrantRoleDto,
    @CurrentSession() s: ActiveSession,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    return answer(
      await this.users.grantRole(userId, body.roleId, body.reason, actorOf(s, req)),
      res,
    );
  }

  @Delete(':userId/roles/:roleId')
  @RequirePermission('USER_MANAGE')
  @ApiOperation({
    operationId: 'revokeRole',
    summary: 'Take a role away from a user',
    description:
      'Requires `USER_MANAGE`. At once. Refused for yourself, and when it would leave fewer than ' +
      'two active administrators.',
  })
  @ApiParam({ name: 'userId', format: 'uuid' })
  @ApiParam({ name: 'roleId', format: 'uuid' })
  @ApiErrors({
    ...SIGNED_IN_ERRORS,
    404: '`ROLE_NOT_HELD`.',
    422: '`CANNOT_CHANGE_OWN_ROLES` or a database rule.',
  })
  async revokeRole(
    @Param('userId', new ParseUUIDPipe()) userId: string,
    @Param('roleId', new ParseUUIDPipe()) roleId: string,
    @CurrentSession() s: ActiveSession,
    @Req() req: Request,
  ) {
    await this.users.revokeRole(userId, roleId, actorOf(s, req));
    return { ok: true as const };
  }

  @Post(':userId/reset-credential')
  @Header('Cache-Control', 'no-store')
  @RequirePermission('USER_MANAGE')
  @ApiOperation({
    operationId: 'resetCredential',
    summary: "Ask to reset a user's password",
    description:
      'Requires `USER_MANAGE`. Gives the user a new one-time password, signs them out everywhere ' +
      'and makes them change it at next sign-in. At once with the one-time password in the ' +
      'answer, or as a CREDENTIAL_RESET request (202) when that is dual approval.',
  })
  @ApiParam({ name: 'userId', format: 'uuid' })
  @ApiOkResponse({ type: RequestOpenedResponse })
  @ApiErrors({ ...VALIDATION_ERROR, ...SIGNED_IN_ERRORS })
  async resetCredential(
    @Param('userId', new ParseUUIDPipe()) userId: string,
    @Body() body: ReasonDto,
    @CurrentSession() s: ActiveSession,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    return answer(await this.users.resetCredential(userId, body.reason, actorOf(s, req)), res);
  }

  @Post(':userId/end-sessions')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @RequirePermission('USER_MANAGE')
  @ApiOperation({
    operationId: 'endUserSessions',
    summary: 'Sign a user out everywhere',
    description: 'Requires `USER_MANAGE`. At once; returns how many sessions were ended.',
  })
  @ApiParam({ name: 'userId', format: 'uuid' })
  @ApiErrors({ ...SIGNED_IN_ERRORS, 404: '`USER_NOT_FOUND`.' })
  async endSessions(
    @Param('userId', new ParseUUIDPipe()) userId: string,
    @CurrentSession() s: ActiveSession,
    @Req() req: Request,
  ) {
    return { ended: await this.users.endSessions(userId, actorOf(s, req)) };
  }
}
