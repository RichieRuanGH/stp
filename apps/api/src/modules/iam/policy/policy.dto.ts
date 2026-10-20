import { Type } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsOptional, Max, Min, ValidateIf } from 'class-validator';

/** Every field optional: send only what changes. Ranges are the database's (CHECK constraints). */
export class UpdateSecurityPolicyDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(5) @Max(120) idleTimeoutMin?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(60) @Max(1440) absoluteTimeoutMin?: number;
  @IsOptional() @IsBoolean() singleSession?: boolean;
  @IsOptional() @Type(() => Number) @IsInt() @Min(3) @Max(10) maxFailedLogins?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(5) @Max(1440) lockoutMin?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(10) @Max(20) passwordMinLength?: number;
  /** Days a closed customer is kept in the lists before it is deleted. */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(3650)
  closedCustomerRetentionDays?: number;
  /** Hours until a waiting request expires; `null` = never. */
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(168)
  approvalExpiryHours?: number | null;
}

export class UpdateApprovalPolicyDto {
  @IsIn(['LOG_ONLY', 'DUAL_APPROVAL']) mode!: 'LOG_ONLY' | 'DUAL_APPROVAL';
}
