import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Req,
} from '@nestjs/common';
import {
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import type { Request } from 'express';
import { ApiErrors, SIGNED_IN_ERRORS, VALIDATION_ERROR } from '../../../common/http/api-docs';
import { requestIdOf } from '../../../common/http/request-id.middleware';
import type { ActiveSession } from '../../auth/auth.service';
import { CurrentSession } from '../../auth/current-session.decorator';
import { RequirePermission } from '../../auth/permissions.guard';
import { CreateRoleDto, UpdateRoleDto } from './role.dto';
import { PermissionListResponse, RoleListResponse } from './role-response';
import { RolesService } from './roles.service';

const actorOf = (session: ActiveSession, req: Request) => ({
  userId: session.user.userId,
  requestId: requestIdOf(req),
  sessionId: session.sessionId,
  clientIp: req.ip ?? null,
  userAgent: req.header('user-agent') ?? null,
});

/** Roles and the permissions they carry. Reading needs USER_MANAGE or ROLE_MANAGE; changing ROLE_MANAGE. */
@ApiTags('Roles')
@Controller('api/v1')
export class RolesController {
  constructor(private readonly roles: RolesService) {}

  @Get('permissions')
  @RequirePermission('ROLE_MANAGE', 'USER_MANAGE')
  @ApiOperation({
    operationId: 'listPermissions',
    summary: 'The permissions a role can carry',
    description:
      'Requires `ROLE_MANAGE` or `USER_MANAGE`. Fixed in the code; one per group of actions.',
  })
  @ApiOkResponse({ type: PermissionListResponse })
  @ApiErrors(SIGNED_IN_ERRORS)
  async permissions() {
    return { rows: await this.roles.permissions() };
  }

  @Get('roles')
  @RequirePermission('ROLE_MANAGE', 'USER_MANAGE')
  @ApiOperation({
    operationId: 'listRoles',
    summary: 'List the roles with their permissions',
    description: 'Requires `ROLE_MANAGE` or `USER_MANAGE`.',
  })
  @ApiOkResponse({ type: RoleListResponse })
  @ApiErrors(SIGNED_IN_ERRORS)
  async list() {
    return { rows: await this.roles.list() };
  }

  @Post('roles')
  @RequirePermission('ROLE_MANAGE')
  @ApiOperation({
    operationId: 'createRole',
    summary: 'Create a role',
    description: 'Requires `ROLE_MANAGE`. Takes effect at once; logged.',
  })
  @ApiCreatedResponse({ description: 'The new role id.' })
  @ApiErrors({ ...VALIDATION_ERROR, ...SIGNED_IN_ERRORS, 409: '`DUPLICATE_ROLE`.' })
  async create(
    @Body() body: CreateRoleDto,
    @CurrentSession() s: ActiveSession,
    @Req() req: Request,
  ) {
    return { roleId: await this.roles.create(body, actorOf(s, req)) };
  }

  @Patch('roles/:roleId')
  @RequirePermission('ROLE_MANAGE')
  @ApiOperation({
    operationId: 'updateRole',
    summary: "Change a role's name, description or permissions",
    description:
      'Requires `ROLE_MANAGE`. `permissions` is the full set the role should have afterwards. ' +
      'Takes effect at the next request; logged. A built-in role is not renamed, and ADMIN never ' +
      'loses a permission.',
  })
  @ApiParam({ name: 'roleId', format: 'uuid' })
  @ApiErrors({ ...VALIDATION_ERROR, ...SIGNED_IN_ERRORS, 404: '`ROLE_NOT_FOUND`.' })
  async update(
    @Param('roleId', new ParseUUIDPipe()) roleId: string,
    @Body() body: UpdateRoleDto,
    @CurrentSession() s: ActiveSession,
    @Req() req: Request,
  ) {
    await this.roles.update(roleId, body, actorOf(s, req));
    return { ok: true as const };
  }

  @Delete('roles/:roleId')
  @HttpCode(200)
  @RequirePermission('ROLE_MANAGE')
  @ApiOperation({
    operationId: 'deleteRole',
    summary: 'Delete a role nobody holds',
    description: 'Requires `ROLE_MANAGE`. Built-in roles cannot be deleted.',
  })
  @ApiParam({ name: 'roleId', format: 'uuid' })
  @ApiErrors({
    ...SIGNED_IN_ERRORS,
    404: '`ROLE_NOT_FOUND`.',
    409: '`ROLE_IN_USE`.',
    422: '`BUILTIN_ROLE`.',
  })
  async remove(
    @Param('roleId', new ParseUUIDPipe()) roleId: string,
    @CurrentSession() s: ActiveSession,
    @Req() req: Request,
  ) {
    await this.roles.remove(roleId, actorOf(s, req));
    return { ok: true as const };
  }
}
