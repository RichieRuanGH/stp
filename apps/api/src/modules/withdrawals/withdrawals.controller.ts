import {
  Body,
  Controller,
  Get,
  Header,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import {
  ApiCreatedResponse,
  ApiHeader,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { ApiError } from '../../common/db/pg-errors';
import { ApiErrors, SIGNED_IN_ERRORS, VALIDATION_ERROR } from '../../common/http/api-docs';
import type { ActiveSession } from '../auth/auth.service';
import { CurrentSession } from '../auth/current-session.decorator';
import { RequirePermission } from '../auth/permissions.guard';
import { actorOf } from '../customers/customers.controller';
import { ManualWithdrawalDto } from './manual-withdrawal.dto';
import { CancelWithdrawalDto, ListWithdrawalsQuery, ResolveWithdrawalDto } from './withdrawal-query.dto';
import {
  WithdrawalDetailResponse,
  WithdrawalEnteredResponse,
  WithdrawalListResponse,
  WithdrawalRequestedResponse,
  WithdrawalResponse,
} from './withdrawal-response';
import { WithdrawalService } from './withdrawal.service';

const IDEMPOTENCY_KEY = /^[\w.:-]{8,200}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@ApiTags('Withdrawals')
@Controller('api/v1/withdrawals')
export class WithdrawalsController {
  constructor(private readonly withdrawals: WithdrawalService) {}

  @Post('manual')
  @RequirePermission('WITHDRAWAL_ENTRY')
  @ApiOperation({
    operationId: 'enterWithdrawalManually',
    summary: 'Enter a withdrawal by hand',
    description: [
      'Requires `WITHDRAWAL_ENTRY` and the entry lock for the customer (`X-Entry-Session`, from',
      '`POST /withdrawals/entry-sessions`). Reads the live RooRooEx balance and refuses an amount',
      'above `available - reserved` (422 `INSUFFICIENT_AVAILABLE_BALANCE`, with the figures); a',
      'balance that cannot be read is 503 `BALANCE_UNAVAILABLE`. Stores the order as `PENDING` and',
      'releases the lock in the same transaction; the debit is sent to RooRooEx afterwards.',
      '',
      '**Idempotency.** `Idempotency-Key` is required. A repeat is answered as the first was (200,',
      'or 202 with the same request); the same key with different contents is 409.',
      '',
      '**Second person.** When manual withdrawals need one (Approval Setting, `WITHDRAWAL_ENTRY`)',
      'the answer is 202 `{ requestId, status: "PENDING" }` and nothing is stored yet; send',
      '`reason` (400 `REASON_REQUIRED` without it). The pending request already counts as reserved.',
    ].join('\n'),
  })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: true,
    schema: { type: 'string', pattern: '^[\\w.:-]{8,200}$' },
  })
  @ApiHeader({
    name: 'X-Entry-Session',
    required: true,
    schema: { type: 'string', format: 'uuid' },
  })
  @ApiCreatedResponse({ type: WithdrawalEnteredResponse })
  @ApiErrors({
    ...SIGNED_IN_ERRORS,
    ...VALIDATION_ERROR,
    202: 'A second person must approve: `WithdrawalRequestedResponse`.',
    409: '`ENTRY_LOCK_LOST`, `DUPLICATE_TRANSACTION_ID` or `IDEMPOTENCY_KEY_REUSED`.',
    422: '`INSUFFICIENT_AVAILABLE_BALANCE`, `INVALID_AMOUNT`, `CUSTOMER_NOT_ACTIVE` or `CUSTOMER_HAS_NO_ACCOUNT`.',
    503: '`BALANCE_UNAVAILABLE`',
  })
  async manual(
    @Body() body: ManualWithdrawalDto,
    @Headers('idempotency-key') key: string | undefined,
    @Headers('x-entry-session') token: string | undefined,
    @CurrentSession() session: ActiveSession,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<WithdrawalEnteredResponse | WithdrawalRequestedResponse> {
    if (!key || !IDEMPOTENCY_KEY.test(key)) {
      throw new ApiError(
        400,
        'IDEMPOTENCY_KEY_REQUIRED',
        'Send an Idempotency-Key of 8 to 200 characters.',
      );
    }
    if (!token || !UUID.test(token)) {
      throw new ApiError(400, 'ENTRY_SESSION_REQUIRED', 'Send the X-Entry-Session of your entry.');
    }
    const outcome = await this.withdrawals.enter(body, token, key, actorOf(session, req));
    if (!outcome.applied) {
      res.status(202);
      return { requestId: outcome.requestId, status: 'PENDING' };
    }
    res.status(outcome.created ? 201 : 200);
    return { withdrawal: outcome.withdrawal };
  }

  @Get()
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'listWithdrawals',
    summary: 'List withdrawals, newest first',
    description:
      'Any signed-in role. Filter by `status`, `customerId`, or `search` (transaction id or ' +
      'customer name, contains, case-insensitive; `%` and `_` are ordinary characters).',
  })
  @ApiOkResponse({ type: WithdrawalListResponse })
  @ApiErrors({ ...SIGNED_IN_ERRORS, ...VALIDATION_ERROR })
  list(@Query() q: ListWithdrawalsQuery): Promise<WithdrawalListResponse> {
    return this.withdrawals.list({
      status: q.status,
      customerId: q.customerId,
      search: q.search,
      riskState: q.riskState,
      limit: q.limit ?? 50,
      offset: q.offset ?? 0,
    });
  }

  @Get(':id')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'getWithdrawal',
    summary: 'One withdrawal, with its history and the calls made to RooRooEx',
    description:
      'Any signed-in role. The calls are summaries (result, status, error, duration); the request ' +
      'and response bodies are not returned.',
  })
  @ApiOkResponse({ type: WithdrawalDetailResponse })
  @ApiErrors({ ...SIGNED_IN_ERRORS, ...VALIDATION_ERROR, 404: '`WITHDRAWAL_NOT_FOUND`' })
  detail(@Param('id', ParseUUIDPipe) id: string): Promise<WithdrawalDetailResponse> {
    return this.withdrawals.detail(id);
  }

  @Post(':id/resolve')
  @HttpCode(200)
  @RequirePermission('WITHDRAWAL_RESOLVE')
  @ApiOperation({
    operationId: 'resolveWithdrawal',
    summary: 'Close a withdrawal whose outcome was not known',
    description:
      'Requires `WITHDRAWAL_RESOLVE`. For a `NEEDS_REVIEW` order, after checking Integral: ' +
      '`DEBITED` makes it `DONE`, `NOT_DEBITED` makes it `FAILED`. Either way the reserved amount ' +
      'is released and the order is never sent again. A note of at least five characters is ' +
      'required. Calls nothing on RooRooEx.',
  })
  @ApiOkResponse({ type: WithdrawalResponse })
  @ApiErrors({
    ...SIGNED_IN_ERRORS,
    ...VALIDATION_ERROR,
    404: '`WITHDRAWAL_NOT_FOUND`',
    409: '`ALREADY_RESOLVED`: closed already, or not waiting for review.',
    422: '`NOTE_TOO_SHORT`',
  })
  resolve(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: ResolveWithdrawalDto,
    @CurrentSession() session: ActiveSession,
    @Req() req: Request,
  ): Promise<WithdrawalResponse> {
    return this.withdrawals.resolve(id, body, actorOf(session, req));
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission('WITHDRAWAL_RESOLVE')
  @ApiOperation({
    operationId: 'cancelWithdrawal',
    summary: 'Cancel a withdrawal the risk review stopped',
    description:
      'Requires `WITHDRAWAL_RESOLVE`. For a `PENDING` order whose risk review was rejected or timed out ' +
      '(it stays `PENDING`, reservation held, so a re-review or a local release has somewhere to land). ' +
      'Ends it as `FAILED` and releases the reservation. Nothing was sent, and nothing is. A reason of ' +
      'at least five characters is required.',
  })
  @ApiErrors({
    ...SIGNED_IN_ERRORS,
    ...VALIDATION_ERROR,
    404: '`WITHDRAWAL_NOT_FOUND`',
    409: '`CANCEL_NOT_ALLOWED`: not pending, or the risk review has not stopped it.',
  })
  async cancel(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: CancelWithdrawalDto,
    @CurrentSession() session: ActiveSession,
    @Req() req: Request,
  ): Promise<void> {
    await this.withdrawals.cancelPending(id, body.reason, actorOf(session, req));
  }
}
