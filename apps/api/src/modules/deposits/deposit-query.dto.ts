import { RISK_STATES, type RiskState } from '../risk-core/risk-state-filter';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { DEPOSIT_STATUSES, WAITING_CONFIRM_REASONS } from '@stp/shared';
import type { DepositStatus, WaitingConfirmReason } from '@stp/shared';

/**
 * Query parameters for a deposit list.
 *
 * `ValidationPipe` runs with `whitelist` and `forbidNonWhitelisted`, so a parameter not
 * declared here is a 400 rather than something silently ignored — a filter the operator set
 * and the server dropped is worse than an error, because the list looks right.
 */
export class ListDepositsQuery {
  @IsOptional() @IsIn(DEPOSIT_STATUSES) status?: DepositStatus;
  @IsOptional() @IsIn(WAITING_CONFIRM_REASONS) reason?: WaitingConfirmReason;
  /**
   * Contains, case-insensitive, on the transaction number, the reference, the customer name or
   * the sender name. Account numbers and full addresses are deliberately not searchable.
   */
  @IsOptional() @IsString() @MaxLength(200) search?: string;
  @IsOptional() @IsString() @MaxLength(50) channel?: string;
  @IsOptional() @IsIn(['FIAT', 'CRYPTO']) kind?: 'FIAT' | 'CRYPTO';
  /** Only deposits whose risk review is waiting, rejected, timed out, or whose completion report was disputed. */
  @IsOptional() @IsIn(RISK_STATES) riskState?: RiskState;

  /** The guide section 4: lists are paginated and `limit` is capped at 100. */
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) offset?: number;
}

/**
 * The reason for marking a deposit failed.
 *
 * Required here, in the DTO, rather than only in `StatusService` — so a missing one is a 400
 * naming the field and the deposit is never moved. FAILED is final and `stp.guard_final` refuses
 * to move it afterwards, so a transition made on the way to refusing would be permanent.
 *
 * Trimmed before validation, which is what makes a reason of three spaces a 400 rather than a
 * stored note that looks like one.
 */
export class MarkFailedDto {
  /** Why the deposit is closed without crediting anyone. The only record of it afterwards. */
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(1)
  @MaxLength(1000)
  reason!: string;
}

/** Re-match, optionally naming the customer to credit when more than one fits. */
export class RematchDto {
  /** One of the customers the sender account belongs to. Absent = let the rules decide. */
  @IsOptional() @IsUUID() customerId?: string;
}

/** Try the credit again. */
export class RetryCreditDto {
  /**
   * Send again although it is not known whether Integral credited it. Only for that case; the
   * same external transaction id is used, so a credit that did go through is refused as a
   * duplicate rather than booked twice.
   */
  @IsOptional() @IsBoolean() resend?: boolean;
}

/** The credit was found on Integral. */
export class ConfirmCreditedDto {
  /** Why — required only when a second person has to approve the confirmation. */
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MaxLength(1000)
  reason?: string;

  /** Integral's own id for the credit (`transactionId`), as the operator read it there. */
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @Matches(/^[A-Za-z0-9_.-]{1,64}$/, {
    message: 'rooRooTransactionId must be 1 to 64 letters, digits, . _ -',
  })
  rooRooTransactionId!: string;
}

/** Correct the asset or the amount of a deposit that could not be credited because of it. */
export class EditDepositDto {
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(1)
  @MaxLength(50)
  asset?: string;

  /** A plain decimal above zero, as text. */
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  grossAmount?: string;

  /** Why it is being changed. Kept with the deposit's history and in the audit event. */
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(1)
  @MaxLength(1000)
  note!: string;
}
