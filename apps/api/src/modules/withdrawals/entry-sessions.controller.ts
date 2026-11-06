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
  Query,
  Req,
} from '@nestjs/common';
import {
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { Request } from 'express';
import { ApiErrors, SIGNED_IN_ERRORS, VALIDATION_ERROR } from '../../common/http/api-docs';
import type { ActiveSession } from '../auth/auth.service';
import { CurrentSession } from '../auth/current-session.decorator';
import { RequirePermission } from '../auth/permissions.guard';
import { actorOf } from '../customers/customers.controller';
import { ListEntryLocksQuery, StartEntrySessionDto } from './entry-session.dto';
import {
  EntryLeaseResponse,
  EntryLocksResponse,
  EntrySessionResponse,
} from './entry-session.response';
import { EntrySessionService, type EntrySession } from './entry-session.service';

const sessionBody = (s: EntrySession): EntrySessionResponse => ({
  sessionToken: s.sessionToken,
  expiresAt: s.expiresAt.toISOString(),
  hardExpiresAt: s.hardExpiresAt.toISOString(),
  figures: [...s.figures],
});

/**
 * The first half of entering a withdrawal: choosing a customer. It takes the customer's entry lock
 * and reads their live balance, so what the operator sees is what the save will be checked
 * against, and nobody else is entering for the same customer at the same time.
 */
@ApiTags('Withdrawals')
@Controller('api/v1/withdrawals')
export class EntrySessionsController {
  constructor(private readonly sessions: EntrySessionService) {}

  @Post('entry-sessions')
  @RequirePermission('WITHDRAWAL_ENTRY')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'startWithdrawalEntrySession',
    summary: 'Choose a customer: take their entry lock and read their live balance',
    description:
      'Requires `WITHDRAWAL_ENTRY`. Refuses a customer who is not ACTIVE or has no RooRooEx ' +
      'account (422). Takes the entry lock; if someone else holds it the answer is 409 ' +
      '`CUSTOMER_LOCKED` (with their name), unless `takeOver` is true, which replaces their lock ' +
      'in one step and is audited. Then asks RooRooEx for the balance: if that fails the lock is ' +
      'released and the answer is 503 `BALANCE_UNAVAILABLE`. The reserved amount is read before ' +
      'the balance. Only currencies the customer holds are listed.',
  })
  @ApiCreatedResponse({ type: EntrySessionResponse })
  @ApiErrors({
    ...SIGNED_IN_ERRORS,
    ...VALIDATION_ERROR,
    404: '`CUSTOMER_NOT_FOUND`',
    409: '`CUSTOMER_LOCKED`: another operator is entering for this customer.',
    422: '`CUSTOMER_NOT_ACTIVE` or `CUSTOMER_HAS_NO_ACCOUNT`.',
    503: '`BALANCE_UNAVAILABLE`: RooRooEx could not be read.',
  })
  async start(
    @Body() body: StartEntrySessionDto,
    @CurrentSession() session: ActiveSession,
    @Req() req: Request,
  ): Promise<EntrySessionResponse> {
    return sessionBody(
      await this.sessions.start(body.customerId, body.takeOver === true, actorOf(session, req)),
    );
  }

  @Post('entry-sessions/:token/renew')
  @HttpCode(200)
  @RequirePermission('WITHDRAWAL_ENTRY')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'renewWithdrawalEntrySession',
    summary: 'Keep the entry lock alive',
    description:
      'Requires `WITHDRAWAL_ENTRY`. Extends the lease by two minutes, never past the hard cap. ' +
      'Does not call RooRooEx. 409 `ENTRY_LOCK_LOST` when the lock has lapsed or was taken over.',
  })
  @ApiOkResponse({ type: EntryLeaseResponse })
  @ApiErrors({ ...SIGNED_IN_ERRORS, ...VALIDATION_ERROR, 409: '`ENTRY_LOCK_LOST`' })
  async renew(@Param('token', ParseUUIDPipe) token: string): Promise<EntryLeaseResponse> {
    const lease = await this.sessions.renew(token);
    return {
      expiresAt: lease.expiresAt.toISOString(),
      hardExpiresAt: lease.hardExpiresAt.toISOString(),
    };
  }

  @Post('entry-sessions/:token/refresh')
  @HttpCode(200)
  @RequirePermission('WITHDRAWAL_ENTRY')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'refreshWithdrawalEntrySession',
    summary: 'Read the live balance again',
    description:
      'Requires `WITHDRAWAL_ENTRY`. Renews the lock and asks RooRooEx again. A failed read is 503 ' +
      '`BALANCE_UNAVAILABLE` but keeps the lock.',
  })
  @ApiOkResponse({ type: EntrySessionResponse })
  @ApiErrors({
    ...SIGNED_IN_ERRORS,
    ...VALIDATION_ERROR,
    409: '`ENTRY_LOCK_LOST`',
    503: '`BALANCE_UNAVAILABLE`',
  })
  async refresh(@Param('token', ParseUUIDPipe) token: string): Promise<EntrySessionResponse> {
    return sessionBody(await this.sessions.refresh(token));
  }

  @Delete('entry-sessions/:token')
  @HttpCode(204)
  @RequirePermission('WITHDRAWAL_ENTRY')
  @ApiOperation({
    operationId: 'endWithdrawalEntrySession',
    summary: 'Leave the customer: release the entry lock',
    description: 'Requires `WITHDRAWAL_ENTRY`. Safe to repeat; an unknown token is not an error.',
  })
  @ApiNoContentResponse()
  @ApiErrors({ ...SIGNED_IN_ERRORS, ...VALIDATION_ERROR })
  async end(@Param('token', ParseUUIDPipe) token: string): Promise<void> {
    await this.sessions.end(token);
  }

  @Delete('entry-locks/:customerId')
  @HttpCode(204)
  @RequirePermission('WITHDRAWAL_ENTRY')
  @ApiOperation({
    operationId: 'unlockWithdrawalCustomer',
    summary: "Remove a customer's entry lock, whoever holds it",
    description:
      'Requires `WITHDRAWAL_ENTRY`. For a lock that is stuck. The holder finds out at their next ' +
      'renewal or save (409 `ENTRY_LOCK_LOST`). Audited. Does not touch reserved amounts, which ' +
      'come from orders and requests, not from the lock. Safe to repeat.',
  })
  @ApiNoContentResponse()
  @ApiErrors({ ...SIGNED_IN_ERRORS, ...VALIDATION_ERROR })
  async unlock(
    @Param('customerId', ParseUUIDPipe) customerId: string,
    @CurrentSession() session: ActiveSession,
    @Req() req: Request,
  ): Promise<void> {
    await this.sessions.unlock(customerId, actorOf(session, req));
  }

  @Get('entry-locks')
  @RequirePermission('WITHDRAWAL_ENTRY')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'listWithdrawalEntryLocks',
    summary: 'Which customers someone is entering a withdrawal for',
    description:
      "Requires `WITHDRAWAL_ENTRY`. Live locks only, with the holder's name. Pass the caller's " +
      'own `exceptSession` to leave their own out. The page uses it to grey customers out.',
  })
  @ApiOkResponse({ type: EntryLocksResponse })
  @ApiErrors({ ...SIGNED_IN_ERRORS, ...VALIDATION_ERROR })
  async locks(@Query() query: ListEntryLocksQuery): Promise<EntryLocksResponse> {
    const held = await this.sessions.listLocks(query.exceptSession);
    return {
      locks: held.map((l) => ({
        customerId: l.customerId,
        heldByName: l.heldByName,
        acquiredAt: l.acquiredAt.toISOString(),
        renewedAt: l.renewedAt.toISOString(),
      })),
    };
  }
}
