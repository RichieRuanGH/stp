import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import {
  ApiAcceptedResponse,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import { ApiErrors, SIGNED_IN_ERRORS, VALIDATION_ERROR } from '../../common/http/api-docs';
import type { Request, Response } from 'express';
import type { ActiveSession } from '../auth/auth.service';
import { CurrentSession } from '../auth/current-session.decorator';
import { RequirePermission } from '../auth/permissions.guard';
import { actorOf, answerOf } from './customers.controller';
import {
  AddAssetsDto,
  CheckWhitelistAccountDto,
  CreateWhitelistEntryDto,
  UpdateWhitelistEntryDto,
} from './whitelist.dto';
import {
  CountWhitelistQuery,
  ListWhitelistQuery,
  WhitelistFacetsQuery,
} from './whitelist-query.dto';
import { PendingRequestResponse } from './customer-response';
import {
  AccountUsersResponse,
  WhitelistCreateResponse,
  WhitelistCountsResponse,
  WhitelistFacetsResponse,
  WhitelistListResponse,
  WhitelistResponse,
} from './whitelist-response';
import { WhitelistService, type WhitelistCreateOutcome } from './whitelist.service';

/**
 * The whitelist.
 *
 * `CUSTOMER_VIEW` reads it masked; `CUSTOMER_VIEW_FULL` is what the `full` flag needs, and
 * that is checked here rather than by a decorator because it depends on the request, not on
 * the route. `CUSTOMER_EDIT` is required to change anything.
 */
@ApiTags('Whitelist')
@Controller('api/v1/whitelist')
export class WhitelistController {
  constructor(private readonly whitelist: WhitelistService) {}

  @Get()
  @RequirePermission('CUSTOMER_VIEW')
  @ApiOperation({
    operationId: 'listWhitelist',
    summary: 'List whitelist entries',
    description:
      'Requires `CUSTOMER_VIEW`. Newest first. Account numbers, addresses and memo tags are ' +
      'returned in full, so two accounts can be told apart. One entry per customer, account and asset.',
  })
  @ApiOkResponse({ type: WhitelistListResponse })
  @ApiErrors({
    ...VALIDATION_ERROR,
    ...SIGNED_IN_ERRORS,
  })
  async list(@Query() query: ListWhitelistQuery) {
    return this.whitelist.list({
      ...(query.customerId ? { customerId: query.customerId } : {}),
      ...(query.entryType ? { entryType: query.entryType } : {}),
      ...(query.status ? { status: query.status } : {}),
      ...(query.search ? { search: query.search } : {}),
      ...(query.currency ? { currency: query.currency } : {}),
      ...(query.network ? { network: query.network } : {}),
      ...(query.institutionCode ? { institutionCode: query.institutionCode } : {}),
      limit: query.limit ?? 50,
      offset: query.offset ?? 0,
    });
  }

  /** Before any `:param` route, so "facets" is never read as an entry id. */
  @Get('facets')
  @RequirePermission('CUSTOMER_VIEW')
  @ApiOperation({
    operationId: 'whitelistFacets',
    summary: 'The values the whitelist filters offer',
    description:
      'Requires `CUSTOMER_VIEW`. The distinct currencies, networks and institution codes of the ' +
      'ACTIVE entries (of one kind, if `entryType` is given): what a filter dropdown lists. No ' +
      'account number or address is in it.',
  })
  @ApiOkResponse({ type: WhitelistFacetsResponse })
  @ApiErrors({ ...VALIDATION_ERROR, ...SIGNED_IN_ERRORS })
  async facets(@Query() query: WhitelistFacetsQuery) {
    return this.whitelist.facets(query.entryType);
  }

  /** Before any `:param` route, so "counts" is never read as an entry id. */
  @Get('counts')
  @RequirePermission('CUSTOMER_VIEW')
  @ApiOperation({
    operationId: 'whitelistCounts',
    summary: 'Count whitelist entries by kind',
    description:
      'Requires `CUSTOMER_VIEW`. Honours `customerId`, `status` and `search` like the list, so the ' +
      'numbers agree with the rows; `entryType` is not a filter here because the kinds are the tabs.',
  })
  @ApiOkResponse({ type: WhitelistCountsResponse })
  @ApiErrors({ ...VALIDATION_ERROR, ...SIGNED_IN_ERRORS })
  async counts(@Query() query: CountWhitelistQuery) {
    return this.whitelist.counts({
      ...(query.customerId ? { customerId: query.customerId } : {}),
      ...(query.status ? { status: query.status } : {}),
      ...(query.search ? { search: query.search } : {}),
    });
  }

  @Post()
  @RequirePermission('CUSTOMER_EDIT')
  @ApiOperation({
    operationId: 'createWhitelistEntry',
    summary: 'Add a bank account or wallet address to a customer',
    description:
      "Requires `CUSTOMER_EDIT`. Created ACTIVE. Send only the chosen kind's fields; a body " +
      'mixing fiat and crypto fields is a 400. The database normalises the institution code and ' +
      'account number, lower-cases an EVM address and upper-cases the network; the answer ' +
      'is the row as stored.',
  })
  @ApiCreatedResponse({ type: WhitelistCreateResponse })
  @ApiAcceptedResponse({
    type: WhitelistCreateResponse,
    description:
      'A second person has to approve: `entries` is empty, `requestIds` has one per asset.',
  })
  @ApiErrors({
    ...VALIDATION_ERROR,
    ...SIGNED_IN_ERRORS,
    409:
      '`ACCOUNT_SHARED`: another customer already uses this account; confirm with ' +
      '`sharedAccountReason`. `DUPLICATE_WHITELIST_ENTRY`: this customer already has an ACTIVE ' +
      'entry for this account and asset.',
    422:
      '`BUSINESS_RULE_REFUSED`: the institution code or account number fails its format (3 to ' +
      '11 and 4 to 34 letters or digits).',
  })
  async create(
    @Body() body: CreateWhitelistEntryDto,
    @CurrentSession() session: ActiveSession,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    return createAnswer(await this.whitelist.create(body, actorOf(session, req)), res);
  }

  @Post('check-account')
  @HttpCode(200)
  @RequirePermission('CUSTOMER_EDIT')
  @ApiOperation({
    operationId: 'checkWhitelistAccount',
    summary: 'Who else already uses this account?',
    description:
      'Requires `CUSTOMER_EDIT`. Normalises the account as the database will and lists the other ' +
      'customers with an ACTIVE entry for it. Ask before adding: if the list is not empty, the ' +
      'operator must confirm and give a reason (`sharedAccountReason`).',
  })
  @ApiOkResponse({ type: AccountUsersResponse })
  @ApiErrors({ ...VALIDATION_ERROR, ...SIGNED_IN_ERRORS })
  async checkAccount(@Body() body: CheckWhitelistAccountDto) {
    return this.whitelist.checkAccount(body);
  }

  @Get(':entryId/assets')
  @RequirePermission('CUSTOMER_VIEW')
  @ApiOperation({
    operationId: 'listWhitelistAssets',
    summary: "The customer's entries for this entry's account, one per asset",
    description: 'Requires `CUSTOMER_VIEW`. Active and disabled, ordered by asset.',
  })
  @ApiParam({ name: 'entryId', format: 'uuid' })
  @ApiOkResponse({ type: WhitelistResponse, isArray: true })
  @ApiErrors({ ...VALIDATION_ERROR, ...SIGNED_IN_ERRORS, 404: '`WHITELIST_ENTRY_NOT_FOUND`.' })
  async assets(@Param('entryId', new ParseUUIDPipe()) entryId: string) {
    return this.whitelist.accountEntries(entryId);
  }

  @Post(':entryId/assets')
  @RequirePermission('CUSTOMER_EDIT')
  @ApiOperation({
    operationId: 'addWhitelistAssets',
    summary: 'Add assets to an existing account',
    description:
      'Requires `CUSTOMER_EDIT`. One new entry per asset, copied from this one (customer, account, ' +
      'label, note). Removing an asset is switching its entry off (`PATCH`, status `DISABLED`).',
  })
  @ApiParam({ name: 'entryId', format: 'uuid' })
  @ApiCreatedResponse({ type: WhitelistCreateResponse })
  @ApiAcceptedResponse({
    type: WhitelistCreateResponse,
    description:
      'A second person has to approve: `entries` is empty, `requestIds` has one per asset.',
  })
  @ApiErrors({
    ...VALIDATION_ERROR,
    ...SIGNED_IN_ERRORS,
    404: '`WHITELIST_ENTRY_NOT_FOUND`.',
    409: '`ACCOUNT_SHARED` or `DUPLICATE_WHITELIST_ENTRY` (that asset is already there).',
  })
  async addAssets(
    @Param('entryId', new ParseUUIDPipe()) entryId: string,
    @Body() body: AddAssetsDto,
    @CurrentSession() session: ActiveSession,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    return createAnswer(await this.whitelist.addAssets(entryId, body, actorOf(session, req)), res);
  }

  @Patch(':entryId')
  @RequirePermission('CUSTOMER_EDIT')
  @ApiOperation({
    operationId: 'updateWhitelistEntry',
    summary: "Change a whitelist entry's label, note or status",
    description:
      'Requires `CUSTOMER_EDIT`. The kind, the format and the account details are frozen: to use ' +
      'another account, add an entry and disable this one. Send only what changed.',
  })
  @ApiParam({ name: 'entryId', format: 'uuid' })
  @ApiOkResponse({ type: WhitelistResponse })
  @ApiAcceptedResponse({
    type: PendingRequestResponse,
    description: 'The change needs a second person: only asked for, nothing changed yet.',
  })
  @ApiErrors({
    ...VALIDATION_ERROR,
    ...SIGNED_IN_ERRORS,
    404: '`WHITELIST_ENTRY_NOT_FOUND`.',
    409: '`ACCOUNT_SHARED`: re-enabling for an account another customer uses needs `sharedAccountReason`. `DUPLICATE_WHITELIST_ENTRY`: re-enabling would make two ACTIVE entries for one account.',
  })
  async update(
    @Param('entryId', new ParseUUIDPipe()) entryId: string,
    @Body() body: UpdateWhitelistEntryDto,
    @CurrentSession() session: ActiveSession,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    return answerOf(await this.whitelist.update(entryId, body, actorOf(session, req)), res);
  }
}

/** 201 with the entries made, or 202 with one request per asset when it was only asked for. */
function createAnswer(
  outcome: WhitelistCreateOutcome,
  res: Response,
): { entries: readonly unknown[]; requestIds: readonly string[] } {
  if (outcome.applied) return { entries: outcome.values, requestIds: [] };
  res.status(202);
  return { entries: [], requestIds: outcome.requestIds };
}
