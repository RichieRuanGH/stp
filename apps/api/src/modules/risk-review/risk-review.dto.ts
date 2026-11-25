import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsInt,
  IsString,
  MaxLength,
  Max,
  Min,
  MinLength,
  ValidateIf,
} from 'class-validator';

const trimmed = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

/** The body of a re-review request: why the item should be reviewed again. */
export class ReReviewDto {
  @Transform(trimmed) @IsString() @MinLength(1) @MaxLength(1000) note!: string;
}

/** The body of a local release request: why the risk review should be overridden. */
export class OverrideRequestDto {
  @Transform(trimmed) @IsString() @MinLength(1) @MaxLength(1000) reason!: string;
}

/**
 * A setting may be left out, but not sent as null. `@IsOptional()` treats null as "left out",
 * and a form turns text that is not a number into null (`JSON.stringify(NaN)`): the save would
 * then change nothing, be logged as a change, and look like it worked.
 */
const Present = () => ValidateIf((_: unknown, value: unknown) => value !== undefined);

/** The body of `PUT /risk/policy`. Send only what changes. */
export class UpdateRiskPolicyDto {
  @Present() @IsBoolean() enabled?: boolean;
  @Present() @Type(() => Number) @IsInt() @Min(1) @Max(1440) timeoutMinutesDeposit?: number;
  @Present() @Type(() => Number) @IsInt() @Min(1) @Max(1440) timeoutMinutesWithdrawal?: number;
  @Present() @IsBoolean() reReviewEnabled?: boolean;
  @Present() @Type(() => Number) @IsInt() @Min(1) @Max(20) overrideMinTimeouts?: number;
  @Present()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10080)
  completionAckOverdueMinutes?: number;
}

/** One review of an item. */
export class RiskReviewResponse {
  readonly reviewId!: string;
  readonly requestNo!: string;
  readonly status!: 'SENT' | 'APPROVED' | 'REJECTED' | 'TIMEOUT' | 'SUPERSEDED';
  /** Who decided: the risk party, or two people locally. Null until decided. */
  readonly decisionSource!: 'VENDOR' | 'LOCAL_APPROVAL' | null;
  readonly decidedAt!: string | null;
  readonly vendorRef!: string | null;
  readonly reason!: string | null;
  readonly previousReviewId!: string | null;
  /** The approval request of a local release. */
  readonly approvalRequestId!: string | null;
  readonly createdAt!: string;
  readonly expiresAt!: string;
}

/** The completion report of a finished item and what the risk party said about it. */
export class RiskCompletionResponse {
  readonly reportId!: string;
  readonly confirmSource!: string;
  readonly rooRooTransactionId!: string | null;
  readonly completedAt!: string;
  readonly ackState!: 'PENDING' | 'CONFIRMED' | 'DISCREPANCY';
  readonly ackedAt!: string | null;
  readonly ackNote!: string | null;
  /** Still unanswered after `completionAckOverdueMinutes`. Only a prompt: nothing waits on it. */
  readonly overdue!: boolean;
}

export class RiskActionsResponse {
  readonly reReview!: boolean;
  readonly requestOverride!: boolean;
  readonly cancelWithdrawal!: boolean;
}

export class RiskSubjectResponse {
  /** Newest first, superseded ones included. */
  readonly reviews!: RiskReviewResponse[];
  readonly completion!: RiskCompletionResponse | null;
  /** What can be done about the item now, ignoring who is asking. */
  readonly actions!: RiskActionsResponse;
}

export class RiskPolicyResponse {
  readonly enabled!: boolean;
  readonly timeoutMinutesDeposit!: number;
  readonly timeoutMinutesWithdrawal!: number;
  readonly reReviewEnabled!: boolean;
  readonly overrideMinTimeouts!: number;
  readonly completionAckOverdueMinutes!: number;
  readonly updatedAt!: string;
}

export class OverrideRequestedResponse {
  readonly approvalRequestId!: string;
}
