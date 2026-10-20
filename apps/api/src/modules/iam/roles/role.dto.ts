import { Transform } from 'class-transformer';
import {
  ArrayUnique,
  IsArray,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';

const trim = () => Transform(({ value }) => (typeof value === 'string' ? value.trim() : value));

export class CreateRoleDto {
  /** Upper-case code: letters, digits and `_`, 2 to 32, starting with a letter. */
  @trim()
  @IsString()
  @Matches(/^[A-Z][A-Z0-9_]{1,31}$/, {
    message: 'roleCode must be 2 to 32 of: A-Z 0-9 _, starting with a letter',
  })
  roleCode!: string;

  @trim() @IsString() @MinLength(1) @MaxLength(100) name!: string;

  @trim() @IsString() @MinLength(1) @MaxLength(500) description!: string;

  /** `iam.permission.permission_code` values. */
  @IsArray() @ArrayUnique() @IsString({ each: true }) permissions!: string[];
}

export class UpdateRoleDto {
  @IsOptional() @trim() @IsString() @MinLength(1) @MaxLength(100) name?: string;
  @IsOptional() @trim() @IsString() @MinLength(1) @MaxLength(500) description?: string;
  /** The full set the role should have afterwards. */
  @IsOptional() @IsArray() @ArrayUnique() @IsString({ each: true }) permissions?: string[];
}
