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
import { ApiCreatedResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { ApiErrors, SIGNED_IN_ERRORS, VALIDATION_ERROR } from '../../common/http/api-docs';
import type { ActiveSession } from '../auth/auth.service';
import { CurrentSession } from '../auth/current-session.decorator';
import { RequirePermission } from '../auth/permissions.guard';
import { actorOf } from '../customers/customers.controller';
import {
  CreateZaiUserDto,
  LinkZaiUserDto,
  LookupZaiUserDto,
  UnlinkedCustomersQuery,
} from './zai-link.dto';
import {
  ZaiCustomerOptionsResponse,
  ZaiLinkDetailResponse,
  ZaiLinkListResponse,
  ZaiLinkResponse,
  ZaiLookupResponse,
} from './zai-link.response';
import { ZaiLinkService } from './zai-link.service';

const ZAI_ERRORS = {
  409: '`ZAI_NOT_CONNECTED`: no credential is switched on. Other 409 codes are named per operation.',
  502: '`ZAI_UNREACHABLE`, `ZAI_AUTH_FAILED` or `ZAI_REQUEST_FAILED`: Zai could not be reached or refused the call.',
};

/**
 * Which Zai user belongs to which customer, and that user's pay-in accounts.
 *
 * `CHANNEL_MANAGE` for everything (an administrator's pages). Every answer is `no-store`: it carries
 * pay-in account details.
 */
@ApiTags('Zai users')
@Controller('api/v1/zai/users')
export class ZaiLinksController {
  constructor(private readonly links: ZaiLinkService) {}

  @Get()
  @RequirePermission('CHANNEL_MANAGE')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'listZaiUsers',
    summary: 'List the customers that have a Zai user',
    description:
      'Requires `CHANNEL_MANAGE`. The environment in use only (production or pre-live), newest first, ' +
      'as last read from Zai. With no credential switched on `connected` is false and the list is ' +
      'empty. The BSB and account number are returned only for a user Zai has approved and is not ' +
      'holding.',
  })
  @ApiOkResponse({ type: ZaiLinkListResponse })
  @ApiErrors({ ...SIGNED_IN_ERRORS })
  list() {
    return this.links.list();
  }

  @Get('customers')
  @RequirePermission('CHANNEL_MANAGE')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'listCustomersWithoutZaiUser',
    summary: 'Active customers that have no Zai user yet',
    description:
      'Requires `CHANNEL_MANAGE`. For the add drawer. In the environment in use; `search` matches the ' +
      'name. At most 50.',
  })
  @ApiOkResponse({ type: ZaiCustomerOptionsResponse })
  @ApiErrors({ ...VALIDATION_ERROR, ...SIGNED_IN_ERRORS, ...ZAI_ERRORS })
  customers(@Query() query: UnlinkedCustomersQuery) {
    return this.links.unlinkedCustomers(query.search ?? null);
  }

  @Get(':id')
  @RequirePermission('CHANNEL_MANAGE')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'showZaiUser',
    summary: 'One Zai user link, read live from Zai',
    description:
      'Requires `CHANNEL_MANAGE`. The user, its wallets (with balance), virtual account and BPAY ' +
      'details, read from Zai now. Writes nothing; Refresh stores what it finds. BPAY details and ' +
      'the virtual account numbers appear only for an approved user that is not on hold.',
  })
  @ApiOkResponse({ type: ZaiLinkDetailResponse })
  @ApiErrors({
    ...VALIDATION_ERROR,
    ...SIGNED_IN_ERRORS,
    ...ZAI_ERRORS,
    404: '`ZAI_LINK_NOT_FOUND`.',
  })
  show(@Param('id', ParseUUIDPipe) id: string) {
    return this.links.detail(id);
  }

  @Post()
  @RequirePermission('CHANNEL_MANAGE')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'createZaiUser',
    summary: 'Create a Zai user for a customer',
    description:
      'Requires `CHANNEL_MANAGE`. Creates the user at Zai (id `stp-cust-<customer id>`, so a repeat ' +
      'picks up the user an earlier try created) and records the link. The wallet is read; a ' +
      'virtual account is not created here. Audited (`RECORD_CREATED`, `ZAI_CALLED`).',
  })
  @ApiCreatedResponse({ type: ZaiLinkResponse })
  @ApiErrors({
    ...VALIDATION_ERROR,
    ...SIGNED_IN_ERRORS,
    ...ZAI_ERRORS,
    404: '`CUSTOMER_NOT_FOUND`.',
    409:
      '`ZAI_NOT_CONNECTED`; `CUSTOMER_ALREADY_LINKED`: the customer has a Zai user in this ' +
      'environment; `CUSTOMER_NOT_ACTIVE`.',
  })
  create(
    @Body() body: CreateZaiUserDto,
    @CurrentSession() session: ActiveSession,
    @Req() req: Request,
  ) {
    return this.links.create(body, actorOf(session, req));
  }

  @Post('lookup')
  @HttpCode(200)
  @RequirePermission('CHANNEL_MANAGE')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'lookupZaiUser',
    summary: 'Preview a Zai user before linking it to a customer',
    description:
      'Requires `CHANNEL_MANAGE`. Reads the Zai user, its wallets and virtual accounts, and reports ' +
      'whether the user (or the customer) is already linked. Writes nothing.',
  })
  @ApiOkResponse({ type: ZaiLookupResponse })
  @ApiErrors({
    ...VALIDATION_ERROR,
    ...SIGNED_IN_ERRORS,
    ...ZAI_ERRORS,
    404: '`CUSTOMER_NOT_FOUND`; `ZAI_USER_NOT_FOUND`.',
  })
  lookup(@Body() body: LookupZaiUserDto) {
    return this.links.lookup(body);
  }

  @Post('link')
  @RequirePermission('CHANNEL_MANAGE')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'linkZaiUser',
    summary: 'Link a customer to a Zai user that already exists',
    description:
      'Requires `CHANNEL_MANAGE`. Claims an existing Zai user (and its wallet, and virtual account if ' +
      'it has one) for the customer. `walletAccountId` is needed only when the user has more than one ' +
      'wallet. Audited (`RECORD_CREATED`, `ZAI_CALLED`).',
  })
  @ApiCreatedResponse({ type: ZaiLinkResponse })
  @ApiErrors({
    ...VALIDATION_ERROR,
    ...SIGNED_IN_ERRORS,
    ...ZAI_ERRORS,
    404: '`CUSTOMER_NOT_FOUND`; `ZAI_USER_NOT_FOUND`.',
    409:
      '`ZAI_NOT_CONNECTED`; `CUSTOMER_ALREADY_LINKED`; `CUSTOMER_NOT_ACTIVE`; ' +
      '`ZAI_USER_ALREADY_LINKED`: another customer holds this Zai user; `ZAI_WALLET_ALREADY_LINKED`.',
    422: '`ZAI_WALLET_CHOICE_REQUIRED`; `ZAI_WALLET_NOT_OF_USER`.',
  })
  link(
    @Body() body: LinkZaiUserDto,
    @CurrentSession() session: ActiveSession,
    @Req() req: Request,
  ) {
    return this.links.link(body, actorOf(session, req));
  }

  @Post(':id/refresh')
  @HttpCode(200)
  @RequirePermission('CHANNEL_MANAGE')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'refreshZaiUser',
    summary: 'Read the user, wallet and virtual account from Zai again',
    description:
      'Requires `CHANNEL_MANAGE`. Stores the verification state, hold flag, wallet and virtual ' +
      'account Zai reports now. Audited (`RECORD_UPDATED`, `ZAI_CALLED`).',
  })
  @ApiOkResponse({ type: ZaiLinkResponse })
  @ApiErrors({
    ...VALIDATION_ERROR,
    ...SIGNED_IN_ERRORS,
    ...ZAI_ERRORS,
    404: '`ZAI_LINK_NOT_FOUND`.',
    409: '`ZAI_NOT_CONNECTED`; `ZAI_ENVIRONMENT_MISMATCH`: the link is of the other environment.',
  })
  refresh(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentSession() session: ActiveSession,
    @Req() req: Request,
  ) {
    return this.links.refresh(id, actorOf(session, req));
  }

  @Post(':id/virtual-account')
  @HttpCode(200)
  @RequirePermission('CHANNEL_MANAGE')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'createZaiVirtualAccount',
    summary: "Create the virtual account of this customer's wallet",
    description:
      'Requires `CHANNEL_MANAGE`. Refused unless Zai approves the user right now (`approved`) and the ' +
      'user is not on hold. Zai answers 202: the account is `pending_activation` until a refresh ' +
      'shows `active`. If the wallet already has one, that one is recorded instead. Audited ' +
      '(`RECORD_UPDATED`, `ZAI_CALLED`).',
  })
  @ApiOkResponse({ type: ZaiLinkResponse })
  @ApiErrors({
    ...VALIDATION_ERROR,
    ...SIGNED_IN_ERRORS,
    ...ZAI_ERRORS,
    404: '`ZAI_LINK_NOT_FOUND`.',
    409:
      '`ZAI_USER_NOT_APPROVED`: not approved, or on hold; `ZAI_NO_WALLET`; `ZAI_NOT_CONNECTED`; ' +
      '`ZAI_ENVIRONMENT_MISMATCH`.',
  })
  createVirtualAccount(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentSession() session: ActiveSession,
    @Req() req: Request,
  ) {
    return this.links.createVirtualAccount(id, actorOf(session, req));
  }

  @Delete(':id')
  @HttpCode(200)
  @RequirePermission('CHANNEL_MANAGE')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'unlinkZaiUser',
    summary: 'Unlink a customer from its Zai user',
    description:
      'Requires `CHANNEL_MANAGE`. Removes the link only. The Zai user, wallet and virtual account ' +
      'are untouched. Answers with the list. Audited (`RECORD_DELETED`).',
  })
  @ApiOkResponse({ type: ZaiLinkListResponse })
  @ApiErrors({
    ...VALIDATION_ERROR,
    ...SIGNED_IN_ERRORS,
    404: '`ZAI_LINK_NOT_FOUND`.',
  })
  unlink(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentSession() session: ActiveSession,
    @Req() req: Request,
  ) {
    return this.links.unlink(id, actorOf(session, req));
  }
}
