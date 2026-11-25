import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { EXTERNAL_TRANSACTION_ID } from '@stp/rooroo-ex-client';
import { RISK_STATES, type RiskState } from '../risk-core/risk-state-filter';

export class ListWithdrawalsQuery {
  @IsOptional() @IsIn(['PENDING', 'PROCESSING', 'DONE', 'FAILED', 'NEEDS_REVIEW']) status?: string;
  @IsOptional() @IsUUID() customerId?: string;
  /** Only orders whose risk review is waiting, rejected, timed out, or whose completion report was disputed. */
  @IsOptional() @IsIn(RISK_STATES) riskState?: RiskState;
  /** Contains, case-insensitive, on the transaction id or the customer's name. */
  @IsOptional() @IsString() @MaxLength(200) search?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) offset?: number;
}

/** The body of `POST /withdrawals/:id/resolve`. */
export class ResolveWithdrawalDto {
  /** `DEBITED`: Integral shows the customer was debited. `NOT_DEBITED`: it shows nothing was. */
  @IsIn(['DEBITED', 'NOT_DEBITED']) outcome!: 'DEBITED' | 'NOT_DEBITED';

  /** What was checked and where: at least five characters. */
  @IsString() @MaxLength(1000) note!: string;

  /** Integral's own transaction id, when the person resolving has it. */
  @IsOptional()
  @IsString()
  @Matches(EXTERNAL_TRANSACTION_ID, {
    message: 'roorooTransactionId has characters Integral does not use',
  })
  roorooTransactionId?: string;
}

/** The body of `POST /withdrawals/:id/cancel`. */
export class CancelWithdrawalDto {
  /** Why the order is cancelled: at least five characters. */
  @IsString() @MaxLength(1000) reason!: string;
}
