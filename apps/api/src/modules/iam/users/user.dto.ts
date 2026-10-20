import { Transform, Type } from 'class-transformer';
import {
  IsEmail,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

const trim = () => Transform(({ value }) => (typeof value === 'string' ? value.trim() : value));

/**
 * Why a change is being made. Required when a second person has to approve it (the service says
 * so with 400 `REASON_REQUIRED`); optional, and logged, when it takes effect at once.
 */
export class ReasonDto {
  @IsOptional() @trim() @IsString() @MaxLength(1000) reason?: string;
}

/** An optional reason, for changes that take effect at once but are still explained. */
export class OptionalReasonDto {
  @IsOptional() @trim() @IsString() @MaxLength(1000) reason?: string;
}

export class CreateUserDto extends ReasonDto {
  /**
   * The person's email address, which is also the username they sign in with. Not case sensitive:
   * it is stored, compared and shown in lower case.
   */
  @Transform(({ value }) => (typeof value === 'string' ? value.trim().toLowerCase() : value))
  @IsEmail()
  @MaxLength(254)
  email!: string;

  @trim() @IsString() @MinLength(1) @MaxLength(200) displayName!: string;
}

/** The name can change. The email cannot: it is the username they sign in with. */
export class UpdateUserDto {
  @IsOptional() @trim() @IsString() @MinLength(1) @MaxLength(200) displayName?: string;
}

export class GrantRoleDto extends ReasonDto {
  @IsUUID() roleId!: string;
}

export class ListUsersQuery {
  @IsOptional() @trim() @IsString() @MaxLength(200) search?: string;
  @IsOptional() @IsIn(['ACTIVE', 'DISABLED']) status?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) offset?: number;
}
