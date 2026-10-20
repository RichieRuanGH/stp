import { Controller, Header, HttpCode, Inject, Post } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { RooRooExClient } from '@stp/rooroo-ex-client';
import { ApiError } from '../../common/db/pg-errors';
import { ApiErrors, SIGNED_IN_ERRORS } from '../../common/http/api-docs';
import { RequirePermission } from '../auth/permissions.guard';
import { ROOROO_EX_CLIENT } from './rooroo-ex.token';

/** A new external transaction id, as Integral generated it. */
export class ExternalTransactionIdResponse {
  readonly id!: string;
}

/**
 * A new external transaction id from RooRooEx (Integral), for the "generate ID" button on manual
 * entry.
 *
 * `DEPOSIT_MANUAL_ENTRY`, the permission of the person typing the deposit in. Nothing is stored:
 * the id only becomes anything when a deposit is entered with it, and from then the usual duplicate
 * rule on manual transaction numbers applies. In `mock` mode the id is a stand-in and nothing
 * reaches Integral.
 */
@ApiTags('RooRooEx')
@Controller('api/v1/rooroo-ex')
export class RooRooExternalIdController {
  constructor(@Inject(ROOROO_EX_CLIENT) private readonly client: RooRooExClient) {}

  @Post('external-transaction-id')
  @HttpCode(200)
  @RequirePermission('DEPOSIT_MANUAL_ENTRY')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'newRooRooExternalTransactionId',
    summary: 'Get a new unique transaction ID from RooRooEx',
    description:
      'Requires `DEPOSIT_MANUAL_ENTRY`. Asks Integral for a new external transaction id ' +
      '(`getNewExternalTxId`) using the saved RooRooEx connection; it signs in first if there is ' +
      'no session token, which spends one OTP code. Nothing is stored. `502 ' +
      'EXTERNAL_ID_UNAVAILABLE` when the connection is not set up or Integral cannot answer.',
  })
  @ApiOkResponse({ type: ExternalTransactionIdResponse })
  @ApiErrors({
    ...SIGNED_IN_ERRORS,
    502: '`EXTERNAL_ID_UNAVAILABLE`: no usable RooRooEx connection, or Integral did not give an id.',
  })
  async generate(): Promise<ExternalTransactionIdResponse> {
    const result = await this.client.newExternalTransactionId();
    if (!result.ok) {
      throw new ApiError(
        502,
        'EXTERNAL_ID_UNAVAILABLE',
        `RooRooEx could not provide an ID: ${result.reason}`,
      );
    }
    return { id: result.id };
  }
}
