import {
  Body,
  Controller,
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
import { requestIdOf } from '../../common/http/request-id.middleware';
import type { ActiveSession } from '../auth/auth.service';
import { CurrentSession } from '../auth/current-session.decorator';
import { RequirePermission } from '../auth/permissions.guard';
import { CreateCustomerDto, UpdateCustomerDto } from './customer.dto';
import { CountCustomersQuery, ListCustomersQuery } from './customer-query.dto';
import {
  PendingRequestResponse,
  BalanceRefreshResponse,
  CustomerSyncResponse,
  CustomerCountsResponse,
  CustomerListResponse,
  LedgerAssetsResponse,
  LedgerDefaultsResponse,
  CustomerResponse,
} from './customer-response';
import { ApiError } from '../../common/db/pg-errors';
import { LedgerBalanceService } from '../stp/ledger-balance.service';
import { CustomersService, type Outcome } from './customers.service';
import { RooRooCustomerSyncService } from './rooroo-customer-sync.service';

/**
 * The customer book.
 *
 * Reading needs `CUSTOMER_VIEW`, which every role holds — an operator cannot work a deposit
 * without seeing who it belongs to. Changing needs `CUSTOMER_EDIT`, which a VIEWER does not
 * have.
 */
@ApiTags('Customers')
@Controller('api/v1/customers')
export class CustomersController {
  constructor(
    private readonly customers: CustomersService,
    private readonly balances: LedgerBalanceService,
    private readonly sync: RooRooCustomerSyncService,
  ) {}

  @Get()
  @RequirePermission('CUSTOMER_VIEW')
  @ApiOperation({
    operationId: 'listCustomers',
    summary: 'List customers',
    description: 'Requires `CUSTOMER_VIEW`. Newest first.',
  })
  @ApiOkResponse({ type: CustomerListResponse })
  @ApiErrors({ ...VALIDATION_ERROR, ...SIGNED_IN_ERRORS })
  async list(@Query() query: ListCustomersQuery) {
    return this.customers.list({
      ...(query.search ? { search: query.search } : {}),
      ...(query.status ? { status: query.status } : {}),
      limit: query.limit ?? 50,
      offset: query.offset ?? 0,
    });
  }

  /**
   * Declared before any `:param` route would be, so "counts" is never read as a customer id.
   * There is no GET-by-id today; this keeps the order right for when there is one.
   */
  @Get('counts')
  @RequirePermission('CUSTOMER_VIEW')
  @ApiOperation({
    operationId: 'customerCounts',
    summary: 'Count customers by status',
    description:
      'Requires `CUSTOMER_VIEW`. Takes the search only: the status tabs are the status filter.',
  })
  @ApiOkResponse({ type: CustomerCountsResponse })
  @ApiErrors({ ...VALIDATION_ERROR, ...SIGNED_IN_ERRORS })
  async counts(@Query() query: CountCustomersQuery) {
    return this.customers.counts({ ...(query.search ? { search: query.search } : {}) });
  }

  @Get('ledger-assets')
  @RequirePermission('CUSTOMER_VIEW')
  @ApiOperation({
    operationId: 'customerLedgerAssets',
    summary: 'The assets the customers ledgers hold',
    description:
      'Requires `CUSTOMER_VIEW`. Distinct asset codes across every stored ledger balance, sorted. ' +
      'Carries nothing about whose they are. Offered as choices when entering a deposit by hand; ' +
      'the asset can still be typed, and is not checked against this list.',
  })
  @ApiOkResponse({ type: LedgerAssetsResponse })
  @ApiErrors({ ...SIGNED_IN_ERRORS })
  async ledgerAssets(): Promise<LedgerAssetsResponse> {
    return { assets: await this.customers.ledgerAssets() };
  }

  @Get('ledger-defaults')
  @RequirePermission('CUSTOMER_VIEW')
  @ApiOperation({
    operationId: 'customerLedgerDefaults',
    summary: 'What the new-customer form can pre-fill',
    description:
      'Requires `CUSTOMER_VIEW`. The `provider` — our own organisation, the one the RooRooEx ' +
      'broker user signs in to — which is the same for every customer. Null until the ' +
      'RooRooEx connection has been set up.',
  })
  @ApiOkResponse({ type: LedgerDefaultsResponse })
  @ApiErrors({ ...SIGNED_IN_ERRORS })
  async ledgerDefaults() {
    return this.customers.ledgerDefaults();
  }

  @Post('sync-from-rooroo')
  @HttpCode(200)
  @RequirePermission('CUSTOMER_EDIT')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'syncCustomersFromRooRoo',
    summary: 'Create the customers that exist on RooRooEx but not here',
    description:
      'Requires `CUSTOMER_EDIT`. Lists the customer organisations on Integral ("Get All ' +
      'Customers Balance"), asks for the legal entities under each ("Get Customer Balance (All ' +
      'Legal Entities)"), and for every `provider` + `cptyOrg` + `cptyAccount` that is not yet a ' +
      'customer creates one (ACTIVE, named after the legal entity) and stores its balances. An ' +
      'account that already is a customer, in any status, is skipped untouched. Each new customer ' +
      'has its change-log row and audit event like one created in the console. An organisation ' +
      'that cannot be read is listed under `failures` and the others are still synced; an account ' +
      'whose names the system does not accept is listed under `skipped`. Read-only towards ' +
      'Integral: nothing that moves money is sent. Signs in first if there is no session token.',
  })
  @ApiOkResponse({ type: CustomerSyncResponse })
  @ApiErrors({
    ...SIGNED_IN_ERRORS,
    502: '`ROOROO_SYNC_FAILED`: no usable RooRooEx connection, or Integral could not list its customers.',
  })
  async syncFromRooRoo(
    @CurrentSession() session: ActiveSession,
    @Req() req: Request,
  ): Promise<CustomerSyncResponse> {
    const summary = await this.sync.syncAll(actorOf(session, req));
    return {
      ...summary,
      skipped: [...summary.skipped],
      failures: [...summary.failures],
    };
  }

  @Post('refresh-balances')
  @HttpCode(200)
  @RequirePermission('CUSTOMER_EDIT')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'refreshCustomerBalances',
    summary: 'Refresh every customer balance from RooRooEx',
    description:
      'Requires `CUSTOMER_EDIT`. Asks Integral (`cptyOrgAccountCcyBalances`, read-only) for the ' +
      'balances of each customer organisation our customers belong to — one call per ' +
      'organisation, signing in first if there is no session token — and replaces the stored ' +
      'balance of every account we hold with what it reports. Accounts under those ' +
      'organisations that are not ours are ignored. Closed customers are not asked about. An ' +
      'organisation whose call fails is listed under `failures` and the others are still ' +
      'refreshed; only when every call fails is the answer `502 BALANCE_REFRESH_FAILED`. ' +
      'Nothing is sent to Integral that moves money.',
  })
  @ApiOkResponse({ type: BalanceRefreshResponse })
  @ApiErrors({
    ...SIGNED_IN_ERRORS,
    502: '`BALANCE_REFRESH_FAILED`: no usable RooRooEx connection, or every call to Integral failed.',
  })
  async refreshBalances(): Promise<BalanceRefreshResponse> {
    const summary = await this.balances.refreshAll();
    const first = summary.failures[0];
    if (first && summary.failures.length === summary.organisations) {
      throw new ApiError(
        502,
        'BALANCE_REFRESH_FAILED',
        `RooRooEx balances could not be read: ${first.reason}`,
      );
    }
    return { ...summary, failures: [...summary.failures] };
  }

  @Post()
  @RequirePermission('CUSTOMER_EDIT')
  @ApiOperation({
    operationId: 'createCustomer',
    summary: 'Create a customer',
    description:
      'Requires `CUSTOMER_EDIT`. Created ACTIVE. Writes `customer.change_log` (CREATE) and an ' +
      'audit event in the same transaction.',
  })
  @ApiCreatedResponse({
    type: CustomerResponse,
    description:
      '201 with the customer. When creating customers needs a second person (Access policy), 202 ' +
      'with `{ requestId, status: "PENDING" }` and nothing created yet; send `reason`.',
  })
  @ApiAcceptedResponse({
    type: PendingRequestResponse,
    description: 'Creating customers needs a second person: only asked for, nothing created yet.',
  })
  @ApiErrors({
    ...VALIDATION_ERROR,
    ...SIGNED_IN_ERRORS,
    409: '`DUPLICATE_LEDGER`: another customer already uses this RooRooEx account.',
  })
  async create(
    @Body() body: CreateCustomerDto,
    @CurrentSession() session: ActiveSession,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const outcome = await this.customers.create(body, actorOf(session, req));
    return answerOf(outcome, res);
  }

  @Patch(':customerId')
  @RequirePermission('CUSTOMER_EDIT')
  @ApiOperation({
    operationId: 'updateCustomer',
    summary: 'Change a customer',
    description:
      'Requires `CUSTOMER_EDIT`. Send only the fields that changed: each is recorded as touched, ' +
      'and a body that changes nothing is a 400. A status change away from ACTIVE is logged as ' +
      'DISABLE, back to ACTIVE as ENABLE. A customer cannot be CLOSED while any of its deposits is ' +
      'not DONE or FAILED yet (409 `CUSTOMER_HAS_OPEN_DEPOSITS`).',
  })
  @ApiParam({ name: 'customerId', format: 'uuid' })
  @ApiOkResponse({ type: CustomerResponse })
  @ApiAcceptedResponse({
    type: PendingRequestResponse,
    description: 'The change needs a second person: only asked for, nothing changed yet.',
  })
  @ApiErrors({
    ...VALIDATION_ERROR,
    ...SIGNED_IN_ERRORS,
    404: '`CUSTOMER_NOT_FOUND`.',
    409: '`DUPLICATE_LEDGER`: another customer already uses this RooRooEx account. `CUSTOMER_HAS_OPEN_DEPOSITS`: closing a customer with a deposit that is not Done or Failed.',
  })
  async update(
    @Param('customerId', new ParseUUIDPipe()) customerId: string,
    @Body() body: UpdateCustomerDto,
    @CurrentSession() session: ActiveSession,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const outcome = await this.customers.update(customerId, body, actorOf(session, req));
    return answerOf(outcome, res);
  }
}

/**
 * The answer to a change that may have needed a second person: the customer when it was made
 * (as before), or 202 with the request that was opened when it was only asked for.
 */
export function answerOf<T>(
  outcome: Outcome<T>,
  res: Response,
): T | { requestId: string; status: 'PENDING' } {
  if (outcome.applied) return outcome.value;
  res.status(202);
  return { requestId: outcome.requestId, status: 'PENDING' };
}

/** Who is acting, from the session and the request — never from the body. */
export function actorOf(session: ActiveSession, req: Request) {
  return {
    userId: session.user.userId,
    requestId: requestIdOf(req),
    sessionId: session.sessionId,
    clientIp: req.ip ?? null,
    userAgent: req.header('user-agent') ?? null,
  };
}
