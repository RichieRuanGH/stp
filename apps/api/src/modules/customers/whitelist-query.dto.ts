import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

/**
 * The counts take the customer, the status and the search, as the list does. No `entryType` (the
 * tabs are that filter), and no `full` — a count is not account detail and
 * there is nothing here to unmask.
 */
export class CountWhitelistQuery {
  @IsOptional() @IsUUID() customerId?: string;
  @IsOptional() @IsIn(['ACTIVE', 'DISABLED']) status?: string;
  @IsOptional() @IsString() @MaxLength(200) search?: string;
}

export class ListWhitelistQuery {
  @IsOptional() @IsUUID() customerId?: string;
  @IsOptional() @IsIn(['FIAT_ACCOUNT', 'CRYPTO_ADDRESS']) entryType?: string;
  @IsOptional() @IsIn(['ACTIVE', 'DISABLED']) status?: string;
  /** Contains, case-insensitive, on the label, the customer name or the account name. */
  @IsOptional() @IsString() @MaxLength(200) search?: string;
  /** Exactly this currency (as stored, compared without regard to case). */
  @IsOptional() @IsString() @MaxLength(50) currency?: string;
  /** Crypto entries on this network. */
  @IsOptional() @IsString() @MaxLength(50) network?: string;
  /** Bank entries at this institution code (as the database normalised it). */
  @IsOptional() @IsString() @MaxLength(40) institutionCode?: string;
  /**
   * Accepted and ignored: account details are always returned in full now (2026-10-15).
   */
  @IsOptional()
  @Transform(({ value }) => value === 'true' || value === true)
  @IsBoolean()
  full?: boolean;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) offset?: number;
}

/** The values the picker's filter dropdowns offer. */
export class WhitelistFacetsQuery {
  @IsOptional() @IsIn(['FIAT_ACCOUNT', 'CRYPTO_ADDRESS']) entryType?: string;
}
