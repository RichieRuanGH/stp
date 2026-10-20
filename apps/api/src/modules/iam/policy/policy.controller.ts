import { Body, Controller, Get, HttpCode, Param, Put, Req } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { ApiErrors, SIGNED_IN_ERRORS, VALIDATION_ERROR } from '../../../common/http/api-docs';
import { requestIdOf } from '../../../common/http/request-id.middleware';
import type { ActiveSession } from '../../auth/auth.service';
import { CurrentSession } from '../../auth/current-session.decorator';
import { RequirePermission } from '../../auth/permissions.guard';
import { UpdateApprovalPolicyDto, UpdateSecurityPolicyDto } from './policy.dto';
import { ApprovalPolicyListResponse, SecurityPolicyResponse } from './policy-response';
import { PolicyService } from './policy.service';

const actorOf = (session: ActiveSession, req: Request) => ({
  userId: session.user.userId,
  requestId: requestIdOf(req),
  sessionId: session.sessionId,
  clientIp: req.ip ?? null,
  userAgent: req.header('user-agent') ?? null,
});

/** Sign-in rules, and which changes need a second person. `SECURITY_POLICY_MANAGE`. */
@ApiTags('Access policy')
@Controller('api/v1')
export class PolicyController {
  constructor(private readonly policy: PolicyService) {}

  @Get('security-policy')
  @RequirePermission('SECURITY_POLICY_MANAGE')
  @ApiOperation({
    operationId: 'getSecurityPolicy',
    summary: 'Timeouts, lockout and password length',
    description: 'Requires `SECURITY_POLICY_MANAGE`.',
  })
  @ApiOkResponse({ type: SecurityPolicyResponse })
  @ApiErrors(SIGNED_IN_ERRORS)
  async security() {
    return this.policy.security();
  }

  @Put('security-policy')
  @HttpCode(200)
  @RequirePermission('SECURITY_POLICY_MANAGE')
  @ApiOperation({
    operationId: 'updateSecurityPolicy',
    summary: 'Change the sign-in rules',
    description:
      'Requires `SECURITY_POLICY_MANAGE`. Send only what changes. At once; logged with before and ' +
      "after. Ranges are the database's: idle 5–120 min, absolute 60–1440 min (above idle), " +
      'failed logins 3–10, lock 5–1440 min, minimum password length 10–20, approval expiry 1–168 h or null.',
  })
  @ApiErrors({
    ...VALIDATION_ERROR,
    ...SIGNED_IN_ERRORS,
    422: 'A database rule, e.g. idle not below absolute.',
  })
  async updateSecurity(
    @Body() body: UpdateSecurityPolicyDto,
    @CurrentSession() s: ActiveSession,
    @Req() req: Request,
  ) {
    await this.policy.updateSecurity(body, actorOf(s, req));
    return { ok: true as const };
  }

  @Get('approval-policy')
  @RequirePermission('SECURITY_POLICY_MANAGE')
  @ApiOperation({
    operationId: 'listApprovalPolicy',
    summary: 'Which changes need a second person',
    description: 'Requires `SECURITY_POLICY_MANAGE`.',
  })
  @ApiOkResponse({ type: ApprovalPolicyListResponse })
  @ApiErrors(SIGNED_IN_ERRORS)
  async approvals() {
    return { rows: await this.policy.approvals() };
  }

  @Put('approval-policy/:requestType')
  @HttpCode(200)
  @RequirePermission('SECURITY_POLICY_MANAGE')
  @ApiOperation({
    operationId: 'setApprovalMode',
    summary: 'Make one kind of change need (or not need) a second person',
    description:
      'Requires `SECURITY_POLICY_MANAGE`. Takes effect at once and is logged. Every kind can be ' +
      'switched except those marked `locked`. Requests already waiting are not affected.',
  })
  @ApiParam({ name: 'requestType' })
  @ApiErrors({
    ...VALIDATION_ERROR,
    ...SIGNED_IN_ERRORS,
    404: '`REQUEST_TYPE_NOT_FOUND`.',
    422: '`NOT_AVAILABLE_YET`: a `locked` kind cannot be set to dual approval.',
  })
  async setApprovalMode(
    @Param('requestType') requestType: string,
    @Body() body: UpdateApprovalPolicyDto,
    @CurrentSession() s: ActiveSession,
    @Req() req: Request,
  ) {
    await this.policy.setApprovalMode(requestType, body.mode, actorOf(s, req));
    return { ok: true as const };
  }
}
