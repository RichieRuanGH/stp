import { EXTERNAL_TRANSACTION_ID } from '@stp/rooroo-ex-client';
import { IsOptional, IsString, IsUUID, Matches, MaxLength, MinLength } from 'class-validator';

/**
 * The body of `POST /withdrawals/manual`.
 *
 * Shape only, as for a manual deposit: whether the amount is above zero, the customer can be
 * debited and the balance covers it are the service's to decide. There is deliberately no field
 * for a balance: what the operator was shown is not evidence, the server reads its own.
 */
export class ManualWithdrawalDto {
  @IsUUID() customerId!: string;

  /** Sent to RooRooEx as the external transaction id, so it must be one it accepts. */
  @IsString()
  @Matches(EXTERNAL_TRANSACTION_ID, {
    message:
      'transactionId must be 1 to 64 letters, digits, underscore, dot or hyphen (it is sent to RooRooEx as the external transaction id)',
  })
  transactionId!: string;

  /** A RooRooEx currency code, one of those the customer holds. */
  @IsString() @MinLength(1) @MaxLength(50) currency!: string;

  /** A STRING, never a number: `numeric(38,18)` outgrows a JavaScript number. */
  @IsString() @MaxLength(60) amount!: string;

  @IsOptional() @IsString() @MaxLength(1000) note?: string;

  /** For the person who approves, when a second person is required. Not stored with the order. */
  @IsOptional() @IsString() @MaxLength(1000) reason?: string;
}
