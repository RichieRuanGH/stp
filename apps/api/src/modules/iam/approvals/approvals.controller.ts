import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { mask } from '../../../common/audit/mask';
import { ApiErrors, SIGNED_IN_ERRORS, VALIDATION_ERROR } from '../../../common/http/api-docs';
import { requestIdOf } from '../../../common/http/request-id.middleware';
import type { ActiveSession } from '../../auth/auth.service';
import { CurrentSession } from '../../auth/current-session.decorator';
import { RequirePermission } from '../../auth/permissions.guard';
import { ApproveDto, ListApprovalsQuery, RejectDto } from './approval.dto';
import {
  ApprovalCountsResponse,
  ApprovalListResponse,
  ApproveResultResponse,
} from './approval-response';
import { ApprovalsService, type ApprovalListItem } from './approvals.service';

const actorOf = (session: ActiveSession, req: Request) => ({
  userId: session.user.userId,
  requestId: requestIdOf(req),
  sessionId: session.sessionId,
  clientIp: req.ip ?? null,
  userAgent: req.header('user-agent') ?? null,
});

/** Anyone who can make or decide some kind of request can open the queue. */
const QUEUE_PERMISSIONS: [string, ...string[]] = [
  'USER_MANAGE',
  'CUSTOMER_EDIT',
  'CUSTOMER_APPROVE',
  'DEPOSIT_RESOLVE',
  'DEPOSIT_APPROVE',
];

const asObject = (v: unknown): Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

/**
 * The approval queue.
 *
 * You see the requests you made and those of kinds you can make or decide; you can decide one only
 * if it is not yours and you hold that kind's approve permission. Approving makes the change
 * itself, in the same transaction (see `ApprovalHandler`), so a refusal by the database leaves the
 * request waiting and the answer says why.
 */
@ApiTags('Approvals')
@Controller('api/v1/approvals')
export class ApprovalsController {
  constructor(private readonly approvals: ApprovalsService) {}

  @Get()
  @RequirePermission(...QUEUE_PERMISSIONS)
  @ApiOperation({
    operationId: 'listApprovals',
    summary: 'List approval requests',
    description:
      'Requires any of the maker or approve permissions. Waiting requests first, then newest. ' +
      'Account numbers and addresses in what was proposed are masked unless you hold ' +
      '`CUSTOMER_VIEW_FULL`.',
  })
  @ApiOkResponse({ type: ApprovalListResponse })
  @ApiErrors({ ...VALIDATION_ERROR, ...SIGNED_IN_ERRORS })
  async list(@Query() query: ListApprovalsQuery, @CurrentSession() s: ActiveSession) {
    const { items, total } = await this.approvals.list(
      {
        status: query.status,
        type: query.type,
        mineOnly: query.mine,
        limit: query.limit ?? 50,
        offset: query.offset ?? 0,
      },
      { userId: s.user.userId, permissions: s.permissions },
    );
    const full = s.permissions.includes('CUSTOMER_VIEW_FULL');
    return { rows: items.map((i) => toResponse(i, full)), total };
  }

  @Get('counts')
  @RequirePermission(...QUEUE_PERMISSIONS)
  @ApiOperation({
    operationId: 'approvalCounts',
    summary: 'How many requests wait for you',
    description: 'Requires any of the maker or approve permissions. For the badge on the menu.',
  })
  @ApiOkResponse({ type: ApprovalCountsResponse })
  @ApiErrors(SIGNED_IN_ERRORS)
  async counts(@CurrentSession() s: ActiveSession) {
    return {
      pendingForMe: await this.approvals.pendingForMe({
        userId: s.user.userId,
        permissions: s.permissions,
      }),
    };
  }

  @Get('required')
  @RequirePermission(...QUEUE_PERMISSIONS)
  @ApiOperation({
    operationId: 'approvalsRequired',
    summary: 'Which kinds of change need a second person',
    description:
      'Requires any of the maker or approve permissions. Lets a form ask for a reason, and ' +
      'say "submit for approval", only where that is what will happen.',
  })
  @ApiOkResponse({ description: '`{ <request type>: true | false }`.' })
  @ApiErrors(SIGNED_IN_ERRORS)
  async required() {
    return this.approvals.requirements();
  }

  @Post(':requestId/approve')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @RequirePermission(...QUEUE_PERMISSIONS)
  @ApiOperation({
    operationId: 'approveRequest',
    summary: 'Approve a request, and make the change',
    description:
      "You need the kind's approve permission and cannot approve your own request. The decision " +
      'and the change happen in one transaction. A new user or a reset login returns a one-time ' +
      'password, once.',
  })
  @ApiParam({ name: 'requestId', format: 'uuid' })
  @ApiOkResponse({ type: ApproveResultResponse })
  @ApiErrors({
    ...VALIDATION_ERROR,
    ...SIGNED_IN_ERRORS,
    404: '`REQUEST_NOT_FOUND`.',
    409: '`REQUEST_ALREADY_DECIDED`.',
    403: '`CANNOT_DECIDE_OWN_REQUEST` or `PERMISSION_DENIED`.',
    422: 'The database refused the change itself; the request stays waiting.',
  })
  async approve(
    @Param('requestId', new ParseUUIDPipe()) requestId: string,
    @Body() body: ApproveDto,
    @CurrentSession() s: ActiveSession,
    @Req() req: Request,
  ) {
    const done = await this.approvals.approve(requestId, body.note, actorOf(s, req));
    const result = done.result ?? {};
    return {
      type: done.type,
      ...(typeof result['temporaryPassword'] === 'string'
        ? { temporaryPassword: result['temporaryPassword'] }
        : {}),
      ...(typeof result['username'] === 'string' ? { username: result['username'] } : {}),
    };
  }

  @Post(':requestId/reject')
  @HttpCode(200)
  @RequirePermission(...QUEUE_PERMISSIONS)
  @ApiOperation({
    operationId: 'rejectRequest',
    summary: 'Reject a request',
    description: 'A comment is required. You cannot reject your own request.',
  })
  @ApiParam({ name: 'requestId', format: 'uuid' })
  @ApiErrors({
    ...VALIDATION_ERROR,
    ...SIGNED_IN_ERRORS,
    404: '`REQUEST_NOT_FOUND`.',
    409: '`REQUEST_ALREADY_DECIDED`.',
  })
  async reject(
    @Param('requestId', new ParseUUIDPipe()) requestId: string,
    @Body() body: RejectDto,
    @CurrentSession() s: ActiveSession,
    @Req() req: Request,
  ) {
    await this.approvals.reject(requestId, body.note, actorOf(s, req));
    return { ok: true as const };
  }

  @Post(':requestId/cancel')
  @HttpCode(200)
  @RequirePermission(...QUEUE_PERMISSIONS)
  @ApiOperation({
    operationId: 'cancelRequest',
    summary: 'Withdraw your own request',
    description: 'Only the person who made it, and only while it waits.',
  })
  @ApiParam({ name: 'requestId', format: 'uuid' })
  @ApiErrors({
    ...SIGNED_IN_ERRORS,
    403: '`NOT_YOUR_REQUEST`.',
    404: '`REQUEST_NOT_FOUND`.',
    409: '`REQUEST_ALREADY_DECIDED`.',
  })
  async cancel(
    @Param('requestId', new ParseUUIDPipe()) requestId: string,
    @CurrentSession() s: ActiveSession,
    @Req() req: Request,
  ) {
    await this.approvals.cancel(requestId, actorOf(s, req));
    return { ok: true as const };
  }
}

function toResponse(i: ApprovalListItem, full: boolean) {
  const r = i.row;
  const show = (v: unknown) => (full ? v : mask(v));
  return {
    requestId: r.request_id,
    type: r.request_type,
    typeName: i.typeName,
    status: r.status,
    target: i.target,
    reason: r.reason,
    requestedBy: i.requestedByName,
    requestedAt: r.requested_at.toISOString(),
    decidedBy: i.decidedByName,
    decidedAt: r.decided_at ? r.decided_at.toISOString() : null,
    decisionNote: r.decision_note,
    proposed: asObject(show(r.proposed_data)),
    before: r.before_data === null ? null : asObject(show(r.before_data)),
    canDecide: i.canDecide,
    canCancel: i.canCancel,
  };
}
