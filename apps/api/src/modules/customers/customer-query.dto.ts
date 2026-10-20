import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';

/**
 * The counts take the search and nothing else. No `status`: the tabs ARE the status filter, so
 * narrowing a tab's count by the tab it labels would make every tab report its own page.
 */
export class CountCustomersQuery {
  @IsOptional() @IsString() @MaxLength(200) search?: string;
}

export class ListCustomersQuery {
  /** Contains, case-insensitive, on the customer name, the organisation or the legal entity. */
  @IsOptional() @IsString() @MaxLength(200) search?: string;
  @IsOptional() @IsIn(['ACTIVE', 'SUSPENDED', 'CLOSED', 'DELETED']) status?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) offset?: number;
}
