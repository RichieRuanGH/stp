import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { REQUEST_TYPES } from './approval-types';

const trim = () => Transform(({ value }) => (typeof value === 'string' ? value.trim() : value));

export class ListApprovalsQuery {
  @IsOptional() @IsIn(['PENDING', 'APPROVED', 'REJECTED', 'CANCELLED', 'EXPIRED']) status?: string;
  @IsOptional() @IsIn(REQUEST_TYPES) type?: string;
  /** Only requests I made. */
  @IsOptional()
  @Transform(({ value }) => value === 'true' || value === true)
  @IsBoolean()
  mine?: boolean;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) offset?: number;
}

export class ApproveDto {
  @IsOptional() @trim() @IsString() @MaxLength(1000) note?: string;
}

/** A rejection must say why. */
export class RejectDto {
  @trim() @IsString() @MinLength(1) @MaxLength(1000) note!: string;
}
