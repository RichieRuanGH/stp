import {
  BadRequestException,
  Body,
  Controller,
  Get,
  ForbiddenException,
  Header,
  Headers,
  HttpCode,
  Param,
  Patch,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import {
  ApiAcceptedResponse,
  ApiBody,
  ApiCreatedResponse,
  ApiHeader,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import { PendingRequestResponse } from '../customers/customer-response';
import { ApiErrors, SIGNED_IN_ERRORS, VALIDATION_ERROR } from '../../common/http/api-docs';
import { requestIdOf } from '../../common/http/request-id.middleware';
import { CurrentSession } from '../auth/current-session.decorator';
import type { ActiveSession } from '../auth/auth.service';
import { RequirePermission } from '../auth/permissions.guard';
import { CreateWhitelistEntryDto } from '../customers/whitelist.dto';
import { ResolveService } from '../stp/resolve.service';
import {
  ChannelResponse,
  CreditConfirmRequestedResponse,
  DepositListResponse,
  EditDepositResponse,
  HistoryEntryResponse,
  ManualEntryResponse,
  MarkFailedResponse,
  RematchOutcomeResponse,
  ResolutionResponse,
  RetryOutcomeResponse,
  SenderDetailsResponse,
  StageCountsResponse,
  WhitelistSenderResponse,
} from './deposit-response';
import {
  ConfirmCreditedDto,
  EditDepositDto,
  ListDepositsQuery,
  MarkFailedDto,
  RematchDto,
  RetryCreditDto,
} from './deposit-query.dto';
import { DepositsService } from './deposits.service';
import { ManualDepositDto } from './manual-deposit.dto';
import { ManualEntryService } from './manual-entry.service';

/**
 * An idempotency key becomes `raw.raw_message.event_id`, which is half of a dedupe key and
 * ends up in the audit trail. Bounded and restricted to characters that survive a log line,
 * because an unbounded header value would reach both.
 */
const IDEMPOTENCY_KEY = /^[\w.:-]{8,200}$/;

@ApiTags('Deposits')
@Controller('api/v1/deposits')
export class DepositsController {
  constructor(
    private readonly deposits: DepositsService,
    private readonly manualEntry: ManualEntryService,
    private readonly resolve: ResolveService,
  ) {}

  /**
   * An operator entering a deposit by hand — the only way a deposit enters the system this
   * sprint (`CLAUDE.md`: MANUAL channel only).
   *
   * 201 when it was stored, 200 when this request repeated one already handled under the same
   * `Idempotency-Key`. The distinction matters to a console deciding whether to say "entered"
   * or "already entered".
   */
  @Post('manual')
  @RequirePermission('DEPOSIT_MANUAL_ENTRY')
  @HttpCode(201)
  @ApiOperation({
    operationId: 'createManualDeposit',
    summary: 'Enter a deposit by hand',
    description: [
      'Requires `DEPOSIT_MANUAL_ENTRY`. The channel is fixed to MANUAL and the operator is taken',
      'from the session; neither can be set in the body. Stores the original message, converts',
      'it, and writes the deposit, its sender match keys, its first status-history row and two',
      'audit events, in one transaction.',
      '',
      '**Two kinds of bad input, answered differently.** A malformed request (an amount sent as a',
      'number, an undeclared field) is a 400 and stores nothing. A failed attempt (an amount of',
      'zero, an account number that does not fit its format, an arrival time in the future) is a',
      '422 `DEPOSIT_NOT_UNDERSTOOD`, and the attempt IS kept as a PARSE_FAILED raw message.',
      '',
      '**Idempotency.** Repeat a request under the same `Idempotency-Key` and it is answered the',
      'way the first one was: 200 with the same deposit, or the same 422.',
      '',
      '**Second person.** When manual transactions need one (Approval Setting, `MANUAL_ENTRY`), the',
      'answer is 202 `{ requestId, status: "PENDING" }` and nothing is stored yet; send `reason`',
      '(400 `REASON_REQUIRED` without it). The entry is checked first, as storing would check it.',
      "Approving stores it as the maker's entry. The `reason` is not part of the stored entry.",
    ].join('\n'),
  })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description:
      'Identifies the REQUEST, not the deposit; becomes `raw.raw_message.event_id`. A key reused ' +
      'for different contents is refused.',
    schema: { type: 'string', pattern: '^[\\w.:-]{8,200}$' },
  })
  @ApiBody({
    type: ManualDepositDto,
    examples: {
      fiat: {
        summary: 'Fiat, AU_BSB',
        value: {
          rail: 'FIAT',
          transactionId: 'OPS-2026-10-08-001',
          currency: 'AUD',
          amount: '48250.00',
          occurredAt: '2026-10-08T02:14:00.000Z',
          senderAccountName: 'Harbour Lane Capital',
          senderAccountScheme: 'AU_BSB',
          senderAccountFields: { bsb: '062-000', account_number: '1048 2231' },
          reference: 'INV-4471',
          note: 'From the CBA statement of 8 Oct',
        },
      },
      crypto: {
        summary: 'Crypto, exactly as the console sends it',
        value: {
          rail: 'CRYPTO',
          transactionId: 'OPS-C1',
          currency: 'USDT_TRX',
          amount: '25',
          occurredAt: '2026-10-08T02:14:00.000Z',
          network: 'TRON',
          txHash: 'a3f1c0de9b',
          note: 'Client sent the hash by email',
        },
      },
    },
  })
  @ApiCreatedResponse({ type: ManualEntryResponse, description: 'Stored.' })
  @ApiAcceptedResponse({
    type: PendingRequestResponse,
    description:
      'Manual transactions need a second person (Approval Setting): only asked for, nothing stored.',
  })
  @ApiOkResponse({
    type: ManualEntryResponse,
    description: 'A repeat of a request already stored under the same `Idempotency-Key`.',
  })
  @ApiErrors({
    ...VALIDATION_ERROR,
    401: SIGNED_IN_ERRORS[401],
    403:
      '`PERMISSION_DENIED`, `CSRF_HEADER_MISSING`, or `CHANNEL_DISABLED` / `SOURCE_DISABLED` ' +
      'when manual entry is switched off. Nothing is stored.',
    409:
      '`DUPLICATE_TRANSACTION_ID` (case-insensitive on MANUAL) or `DUPLICATE_TX_HASH` (the same ' +
      'network and hash, on any channel). Nothing is stored.',
    422:
      '`DEPOSIT_NOT_UNDERSTOOD`: kept as a failed attempt; the message names the field. ' +
      '`IDEMPOTENCY_KEY_REUSED`: the key was used for different contents.',
  })
  async manual(
    @Body() body: ManualDepositDto,
    @CurrentSession() session: ActiveSession,
    @Req() req: Request,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    if (idempotencyKey !== undefined && !IDEMPOTENCY_KEY.test(idempotencyKey)) {
      throw new BadRequestException(
        'Idempotency-Key must be 8 to 200 characters of letters, digits, dot, colon, dash or underscore.',
      );
    }

    const result = await this.manualEntry.enter(
      body,
      {
        userId: session.user.userId,
        requestId: requestIdOf(req),
        sessionId: session.sessionId,
        clientIp: req.ip ?? null,
        userAgent: req.header('user-agent') ?? null,
      },
      idempotencyKey,
    );

    // Only asked for: nothing is stored until a second person approves it.
    if (!result.applied) {
      req.res?.status(202);
      return { requestId: result.requestId, status: 'PENDING' as const };
    }
    if (!result.created) req.res?.status(200);
    return { ...result.deposit, rawMessageId: result.rawMessageId };
  }

  @Get()
  @RequirePermission('DEPOSIT_VIEW')
  @ApiOperation({
    operationId: 'listDeposits',
    summary: 'List deposits',
    description: 'Requires `DEPOSIT_VIEW`. Newest first, by when the system received them.',
  })
  @ApiOkResponse({ type: DepositListResponse })
  @ApiErrors({ ...VALIDATION_ERROR, ...SIGNED_IN_ERRORS })
  async list(@Query() query: ListDepositsQuery) {
    return this.deposits.list({
      ...(query.status ? { status: query.status } : {}),
      ...(query.reason ? { reason: query.reason } : {}),
      ...(query.search ? { search: query.search } : {}),
      ...(query.channel ? { channel: query.channel } : {}),
      ...(query.riskState ? { riskState: query.riskState } : {}),
      ...(query.kind ? { kind: query.kind } : {}),
      limit: query.limit ?? 50,
      offset: query.offset ?? 0,
    });
  }

  @Get('waiting')
  @RequirePermission('DEPOSIT_VIEW')
  @ApiOperation({
    operationId: 'listWaitingConfirm',
    summary: 'List the Waiting Confirm queue',
    description:
      'Requires `DEPOSIT_VIEW`. Status is fixed to WAITING_CONFIRM, and any `status` sent is ' +
      'ignored. Newest first.',
  })
  @ApiOkResponse({ type: DepositListResponse })
  @ApiErrors({ ...VALIDATION_ERROR, ...SIGNED_IN_ERRORS })
  async waiting(@Query() query: ListDepositsQuery) {
    return this.deposits.waitingConfirm({
      ...(query.reason ? { reason: query.reason } : {}),
      ...(query.search ? { search: query.search } : {}),
      ...(query.channel ? { channel: query.channel } : {}),
      ...(query.kind ? { kind: query.kind } : {}),
      limit: query.limit ?? 50,
      offset: query.offset ?? 0,
    });
  }

  @Get('channels')
  @RequirePermission('DEPOSIT_VIEW')
  @ApiOperation({
    operationId: 'listDepositChannels',
    summary: 'List the channels deposits come from',
    description:
      'Requires `DEPOSIT_VIEW`. Every channel in `stp.channel`, active or not, for the channel ' +
      'filter. Read from the database, so a new channel appears without a console change.',
  })
  @ApiOkResponse({ type: [ChannelResponse] })
  @ApiErrors(SIGNED_IN_ERRORS)
  async channels() {
    return this.deposits.channels();
  }

  @Get('counts')
  @RequirePermission('DEPOSIT_VIEW')
  @ApiOperation({
    operationId: 'depositCounts',
    summary: 'Count deposits by stage and by Waiting Confirm reason',
    description: 'Requires `DEPOSIT_VIEW`. Unfiltered; drives the stage pipeline header.',
  })
  @ApiOkResponse({ type: StageCountsResponse })
  @ApiErrors(SIGNED_IN_ERRORS)
  async counts() {
    return this.deposits.counts();
  }

  /**
   * Runs the match again for one deposit, now.
   *
   * `DEPOSIT_RESOLVE`, not `DEPOSIT_VIEW`: a re-match can attach money to a customer. The answer
   * carries the new status and reason so the console can show the outcome without a second
   * request — and without guessing, which is how a screen comes to disagree with the database.
   *
   * A deposit that is not in Waiting Confirm comes back 409 naming the status it is actually in;
   * see `ResolveService.rematch`.
   */
  @Post(':txnId/rematch')
  @HttpCode(200)
  @RequirePermission('DEPOSIT_RESOLVE')
  @ApiOperation({
    operationId: 'rematchDeposit',
    summary: 'Match a Waiting Confirm deposit again, now',
    description:
      'Requires `DEPOSIT_RESOLVE`. Synchronous, in one transaction: moves the deposit to ' +
      'PROCESSING, runs the customer match, records the attempt, and either keeps it in ' +
      'PROCESSING with the customer filled in or returns it to WAITING_CONFIRM with the reason ' +
      'decided now. Fixes only the customer reasons.',
  })
  @ApiParam({ name: 'txnId', format: 'uuid' })
  @ApiOkResponse({ type: RematchOutcomeResponse })
  @ApiErrors({
    ...VALIDATION_ERROR,
    ...SIGNED_IN_ERRORS,
    404: '`DEPOSIT_NOT_FOUND`.',
    409: '`STATUS_CHANGED_MEANWHILE`: not in Waiting Confirm (any more); the message names its status.',
  })
  async rematch(
    @Param('txnId', new ParseUUIDPipe()) txnId: string,
    @Body() body: RematchDto,
    @CurrentSession() session: ActiveSession,
    @Req() req: Request,
  ) {
    return this.resolve.rematch(txnId, actorOf(session, req), body.customerId);
  }

  /** What is wrong with a waiting deposit and what can be done about it. */
  @Get(':txnId/resolution')
  @RequirePermission('DEPOSIT_RESOLVE')
  @ApiOperation({
    operationId: 'depositResolution',
    summary: 'What a Waiting Confirm deposit is waiting on, and what can be done',
    description:
      'Requires `DEPOSIT_RESOLVE`. For a customer reason: the customers the latest match looked ' +
      'at. For a RooRoo failure: the customer and its RooRooEx account, and what the credit ' +
      "attempts left behind (`failure.kind`, Integral's `errorCode`, the external transaction id).",
  })
  @ApiParam({ name: 'txnId', format: 'uuid' })
  @ApiOkResponse({ type: ResolutionResponse })
  @ApiErrors({ ...SIGNED_IN_ERRORS, 404: '`DEPOSIT_NOT_FOUND`.' })
  async resolution(@Param('txnId', new ParseUUIDPipe()) txnId: string) {
    return this.resolve.describe(txnId);
  }

  /** Tries a RooRoo-failed credit again, now. */
  @Post(':txnId/retry')
  @HttpCode(200)
  @RequirePermission('DEPOSIT_RESOLVE')
  @ApiOperation({
    operationId: 'retryDepositCredit',
    summary: 'Try the RooRooEx credit of a Waiting Confirm deposit again, now',
    description:
      'Requires `DEPOSIT_RESOLVE`. Only for ROOROO_DEPOSIT_FAILED. Where nothing moved (not sent, ' +
      'refused, not ready) it simply sends. Where the outcome is unknown it is refused with ' +
      '`OUTCOME_UNKNOWN` unless `resend` is true; sending again uses the same external ' +
      'transaction id, so a credit that did go through is refused as a duplicate, not booked ' +
      'twice. Where Integral already accepted it, `ALREADY_CREDITED`: confirm it instead. ' +
      'Synchronous: waits for Integral and answers with where the deposit ended up.',
  })
  @ApiParam({ name: 'txnId', format: 'uuid' })
  @ApiOkResponse({ type: RetryOutcomeResponse })
  @ApiErrors({
    ...VALIDATION_ERROR,
    ...SIGNED_IN_ERRORS,
    404: '`DEPOSIT_NOT_FOUND`.',
    409: '`STATUS_CHANGED_MEANWHILE`, or `OUTCOME_UNKNOWN` (resend not chosen).',
    422: '`NOT_A_ROOROO_FAILURE`, or `ALREADY_CREDITED`.',
  })
  async retry(
    @Param('txnId', new ParseUUIDPipe()) txnId: string,
    @Body() body: RetryCreditDto,
    @CurrentSession() session: ActiveSession,
    @Req() req: Request,
  ) {
    return this.resolve.retryCredit(txnId, actorOf(session, req), { resend: body.resend === true });
  }

  /** The credit was found on Integral: record it and finish the deposit. */
  @Post(':txnId/confirm-credited')
  @HttpCode(200)
  @RequirePermission('DEPOSIT_RESOLVE')
  @ApiOperation({
    operationId: 'confirmDepositCredited',
    summary: 'Record that Integral did credit this deposit, and finish it',
    description:
      'Requires `DEPOSIT_RESOLVE`. The operator looked the credit up on Integral and gives its ' +
      'transaction id; nothing is sent. Only where a credit may exist (outcome unknown, or accepted ' +
      "without an id). The deposit becomes DONE with a MANUAL pairing in the operator's name.",
  })
  @ApiParam({ name: 'txnId', format: 'uuid' })
  @ApiOkResponse({ type: MarkFailedResponse })
  @ApiAcceptedResponse({
    type: CreditConfirmRequestedResponse,
    description: 'A second person has to approve the confirmation: the deposit is still waiting.',
  })
  @ApiErrors({
    ...VALIDATION_ERROR,
    ...SIGNED_IN_ERRORS,
    404: '`DEPOSIT_NOT_FOUND`.',
    409: '`STATUS_CHANGED_MEANWHILE`, or `ROOROO_ID_ALREADY_USED`.',
    422: '`NOT_A_ROOROO_FAILURE`, or `NOTHING_TO_CONFIRM`.',
  })
  async confirmCredited(
    @Param('txnId', new ParseUUIDPipe()) txnId: string,
    @Body() body: ConfirmCreditedDto,
    @CurrentSession() session: ActiveSession,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const made = await this.resolve.confirmCredited(
      txnId,
      body.rooRooTransactionId,
      actorOf(session, req),
      body.reason,
    );
    // Asked for, not done: a second person has to approve it, and the deposit is still waiting.
    if (made.requestId) {
      res.status(202);
      return { txnId, requestId: made.requestId, status: 'PENDING' as const };
    }
    return { txnId, status: 'DONE' as const };
  }

  /** Corrects the asset or the amount before a retry. */
  @Patch(':txnId/details')
  @RequirePermission('DEPOSIT_RESOLVE')
  @ApiOperation({
    operationId: 'editWaitingDeposit',
    summary: 'Correct the asset or amount of a Waiting Confirm deposit',
    description:
      'Requires `DEPOSIT_RESOLVE`. Only where nothing was credited (not ready, not sent, ' +
      "refused). A note is required and kept in the deposit's history and the audit event. The " +
      'sender is never editable; add it to the whitelist instead.',
  })
  @ApiParam({ name: 'txnId', format: 'uuid' })
  @ApiOkResponse({ type: EditDepositResponse })
  @ApiErrors({
    ...VALIDATION_ERROR,
    ...SIGNED_IN_ERRORS,
    404: '`DEPOSIT_NOT_FOUND`.',
    409: '`STATUS_CHANGED_MEANWHILE`.',
    422: '`NOT_A_ROOROO_FAILURE`, or `EDIT_NOT_ALLOWED` (it may already be credited).',
  })
  async editDetails(
    @Param('txnId', new ParseUUIDPipe()) txnId: string,
    @Body() body: EditDepositDto,
    @CurrentSession() session: ActiveSession,
    @Req() req: Request,
  ) {
    return this.resolve.editDeposit(
      txnId,
      { asset: body.asset, grossAmount: body.grossAmount },
      body.note,
      actorOf(session, req),
    );
  }

  /** The sender of an unmatched deposit, in full. */
  @Get(':txnId/sender')
  @RequirePermission('DEPOSIT_RESOLVE')
  @ApiOperation({
    operationId: 'depositSender',
    summary: 'The sender account of an unmatched deposit, in full',
    description:
      'Requires `DEPOSIT_RESOLVE` and `CUSTOMER_VIEW_FULL`, and writes a `SENSITIVE_VIEWED` audit ' +
      'event. Only for a deposit waiting on NO_CUSTOMER_MATCH. Fills the form that puts the ' +
      'sender on a whitelist; nothing is saved by reading it.',
  })
  @ApiParam({ name: 'txnId', format: 'uuid' })
  @ApiOkResponse({ type: SenderDetailsResponse })
  @ApiErrors({
    ...SIGNED_IN_ERRORS,
    404: '`DEPOSIT_NOT_FOUND`.',
    422: '`NOT_AN_UNMATCHED_DEPOSIT`.',
  })
  @Header('Cache-Control', 'no-store')
  async sender(
    @Param('txnId', new ParseUUIDPipe()) txnId: string,
    @CurrentSession() session: ActiveSession,
    @Req() req: Request,
  ) {
    if (!session.permissions.includes('CUSTOMER_VIEW_FULL')) {
      throw new ForbiddenException('Seeing a sender account in full needs CUSTOMER_VIEW_FULL.');
    }
    return this.deposits.senderDetails(txnId, actorOf(session, req));
  }

  /** Adds an account to a customer's whitelist, from an unmatched deposit. */
  @Post(':txnId/whitelist-sender')
  @HttpCode(200)
  @RequirePermission('DEPOSIT_RESOLVE')
  @ApiOperation({
    operationId: 'whitelistDepositSender',
    summary: "Add the sender of an unmatched deposit to a customer's whitelist",
    description:
      'Requires `DEPOSIT_RESOLVE` and `CUSTOMER_EDIT`. The body is a whitelist entry exactly as ' +
      'the operator confirmed it (they could correct what `GET /:txnId/sender` gave them). Only ' +
      "for a deposit waiting on NO_CUSTOMER_MATCH, and of the deposit's own kind. Then retry.",
  })
  @ApiParam({ name: 'txnId', format: 'uuid' })
  @ApiOkResponse({ type: WhitelistSenderResponse })
  @ApiErrors({
    ...VALIDATION_ERROR,
    ...SIGNED_IN_ERRORS,
    404: '`DEPOSIT_NOT_FOUND`.',
    409: 'The same account is already on an active whitelist entry.',
    422: '`NOT_AN_UNMATCHED_DEPOSIT`, or `WRONG_ENTRY_KIND`.',
  })
  async whitelistSender(
    @Param('txnId', new ParseUUIDPipe()) txnId: string,
    @Body() body: CreateWhitelistEntryDto,
    @CurrentSession() session: ActiveSession,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    // Two permissions: it resolves a deposit AND creates a whitelist entry.
    if (!session.permissions.includes('CUSTOMER_EDIT')) {
      throw new ForbiddenException('Adding a whitelist entry needs CUSTOMER_EDIT.');
    }
    const made = await this.deposits.whitelistSender(txnId, body, actorOf(session, req));
    if ('requestId' in made) res.status(202);
    return made;
  }

  /** Everything that happened to a deposit. */
  @Get(':txnId/history')
  @RequirePermission('DEPOSIT_VIEW')
  @ApiOperation({
    operationId: 'depositHistory',
    summary: 'The history of one deposit',
    description:
      'Requires `DEPOSIT_VIEW`. Oldest first: each change of status (who, why, note) and each call ' +
      'to RooRooEx (attempt, result, what it said). Never the request or answer of a call.',
  })
  @ApiParam({ name: 'txnId', format: 'uuid' })
  @ApiOkResponse({ type: HistoryEntryResponse, isArray: true })
  @ApiErrors({ ...SIGNED_IN_ERRORS, 404: '`DEPOSIT_NOT_FOUND`.' })
  async history(@Param('txnId', new ParseUUIDPipe()) txnId: string) {
    const rows = await this.deposits.history(txnId);
    return rows.map((r) => ({ ...r, at: r.at.toISOString() }));
  }

  /** Closes a deposit without crediting anyone. The reason is required (decisions.md §5). */
  @Post(':txnId/fail')
  @HttpCode(200)
  @RequirePermission('DEPOSIT_RESOLVE')
  @ApiOperation({
    operationId: 'markDepositFailed',
    summary: 'Close a Waiting Confirm deposit without crediting anyone',
    description:
      'Requires `DEPOSIT_RESOLVE`. FAILED is final: the database refuses any later change, so ' +
      'the reason is the only record of why.',
  })
  @ApiParam({ name: 'txnId', format: 'uuid' })
  @ApiOkResponse({ type: MarkFailedResponse })
  @ApiErrors({
    ...VALIDATION_ERROR,
    ...SIGNED_IN_ERRORS,
    404: '`DEPOSIT_NOT_FOUND`.',
    409: '`STATUS_CHANGED_MEANWHILE`: not in Waiting Confirm (any more); the message names its status.',
  })
  async markFailed(
    @Param('txnId', new ParseUUIDPipe()) txnId: string,
    @Body() body: MarkFailedDto,
    @CurrentSession() session: ActiveSession,
    @Req() req: Request,
  ) {
    await this.resolve.markFailed(txnId, body.reason, actorOf(session, req));
    return { txnId, status: 'FAILED' as const };
  }
}

/** Who is acting, from the session and the request — never from the body. */
function actorOf(session: ActiveSession, req: Request) {
  return {
    userId: session.user.userId,
    requestId: requestIdOf(req),
    sessionId: session.sessionId,
    clientIp: req.ip ?? null,
    userAgent: req.header('user-agent') ?? null,
  };
}
