import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Req,
} from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { ApiError } from '../../common/db/pg-errors';
import { ApiErrors, SIGNED_IN_ERRORS, VALIDATION_ERROR } from '../../common/http/api-docs';
import type { ActiveSession } from '../auth/auth.service';
import { CurrentSession } from '../auth/current-session.decorator';
import { RequirePermission } from '../auth/permissions.guard';
import { actorOf } from '../customers/customers.controller';
import type { ReviewSubject } from '../risk-core/risk-review.repository';
import { RiskActionsService } from './risk-actions.service';
import {
  OverrideRequestDto,
  OverrideRequestedResponse,
  ReReviewDto,
  RiskPolicyResponse,
  RiskSubjectResponse,
  UpdateRiskPolicyDto,
} from './risk-review.dto';
import { RiskQueryService } from './risk-query.service';

/** `deposit` or `withdrawal`, in the path. Anything else is not a thing with a risk review. */
function subjectOf(kind: string, id: string): ReviewSubject {
  if (kind === 'deposit') return { kind: 'DEPOSIT', txnId: id };
  if (kind === 'withdrawal') return { kind: 'WITHDRAWAL', withdrawalId: id };
  throw new ApiError(404, 'SUBJECT_NOT_FOUND', 'Only deposits and withdrawals have a risk review.');
}

@ApiTags('Risk review')
@Controller('api/v1/risk')
export class RiskReviewController {
  constructor(
    private readonly query: RiskQueryService,
    private readonly actions: RiskActionsService,
  ) {}

  @Get('subjects/:kind/:id')
  @Header('Cache-Control', 'no-store')
  @RequirePermission('RISK_VIEW')
  @ApiOperation({
    operationId: 'getRiskSubject',
    summary:
      'The risk reviews of a deposit or withdrawal, its completion report, and what can be done',
    description:
      'Requires `RISK_VIEW`. `kind` is `deposit` or `withdrawal`. Reviews are newest first, superseded ' +
      'ones included. `actions` says what the item allows now (a re-review, a local release, cancelling a ' +
      'withdrawal) regardless of who asks; the permission to do it is checked when it is done.',
  })
  @ApiOkResponse({ type: RiskSubjectResponse })
  @ApiErrors({ ...SIGNED_IN_ERRORS, 404: '`SUBJECT_NOT_FOUND`' })
  subject(
    @Param('kind') kind: string,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<RiskSubjectResponse> {
    return this.query.subject(subjectOf(kind, id));
  }

  @Post('subjects/:kind/:id/re-review')
  @HttpCode(200)
  @RequirePermission('RISK_MANAGE')
  @ApiOperation({
    operationId: 'requestRiskReReview',
    summary: 'Send a rejected or timed-out item back to the risk party',
    description:
      'Requires `RISK_MANAGE`. Same instruction only; a deposit goes back to PROCESSING to wait for the new ' +
      'answer, a withdrawal stays PENDING. A note is required.',
  })
  @ApiErrors({
    ...SIGNED_IN_ERRORS,
    ...VALIDATION_ERROR,
    409: '`RE_REVIEW_DISABLED`, `RE_REVIEW_NOT_ALLOWED` or `INSTRUCTION_CHANGED`',
  })
  async reReview(
    @Param('kind') kind: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: ReReviewDto,
    @CurrentSession() session: ActiveSession,
    @Req() req: Request,
  ): Promise<void> {
    await this.actions.reReview(subjectOf(kind, id), body.note, actorOf(session, req));
  }

  @Post('subjects/:kind/:id/override-request')
  @HttpCode(202)
  @RequirePermission('RISK_OVERRIDE_REQUEST')
  @ApiOperation({
    operationId: 'requestRiskOverride',
    summary: 'Ask for a timed-out review to be released locally by two people',
    description:
      'Requires `RISK_OVERRIDE_REQUEST`. Only while local release is switched on in the approval settings ' +
      '(the default), and only for a review that timed out, never for an instruction the risk ' +
      'party rejected. This only asks: a different person with `RISK_OVERRIDE_APPROVE` must approve the ' +
      'request in the approval queue before anything is released.',
  })
  @ApiOkResponse({ type: OverrideRequestedResponse })
  @ApiErrors({
    ...SIGNED_IN_ERRORS,
    ...VALIDATION_ERROR,
    409: '`OVERRIDE_NOT_ALLOWED` or `OVERRIDE_ALREADY_REQUESTED`',
  })
  override(
    @Param('kind') kind: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: OverrideRequestDto,
    @CurrentSession() session: ActiveSession,
    @Req() req: Request,
  ): Promise<OverrideRequestedResponse> {
    return this.actions.requestOverride(subjectOf(kind, id), body.reason, actorOf(session, req));
  }

  @Get('policy')
  @Header('Cache-Control', 'no-store')
  @RequirePermission('RISK_VIEW')
  @ApiOperation({
    operationId: 'getRiskPolicy',
    summary: 'The risk review settings',
    description: 'Requires `RISK_VIEW`.',
  })
  @ApiOkResponse({ type: RiskPolicyResponse })
  @ApiErrors({ ...SIGNED_IN_ERRORS })
  policy(): Promise<RiskPolicyResponse> {
    return this.query.policy();
  }

  @Put('policy')
  @RequirePermission('RISK_MANAGE')
  @ApiOperation({
    operationId: 'updateRiskPolicy',
    summary: 'Change the risk review settings',
    description:
      'Requires `RISK_MANAGE`. Send only what changes. Every change is recorded with what the settings ' +
      'were and are. Switching the channel off does not release anything: reviews still time out.',
  })
  @ApiOkResponse({ type: RiskPolicyResponse })
  @ApiErrors({
    ...SIGNED_IN_ERRORS,
    ...VALIDATION_ERROR,
    400: '`NOTHING_TO_CHANGE` or an invalid value',
  })
  updatePolicy(
    @Body() body: UpdateRiskPolicyDto,
    @CurrentSession() session: ActiveSession,
    @Req() req: Request,
  ): Promise<RiskPolicyResponse> {
    return this.query.updatePolicy(body, actorOf(session, req));
  }
}
