import { Transform } from 'class-transformer';
import { IsBoolean, IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';

const trim = () => Transform(({ value }) => (typeof value === 'string' ? value.trim() : value));

/**
 * The RooRooEx connection, as the console saves it.
 *
 * `password` and `totpSecret` are the two secrets and are the only fields that may be left out:
 * leaving one out keeps the value already stored. They are never trimmed or altered — a password
 * is exactly what was typed — and no response ever contains either.
 */
export class UpdateRooRooConnectionDto {
  /** Integral's base URL, `https://…` with no trailing slash. */
  @trim()
  @IsString()
  @Matches(/^https:\/\/\S+[^/\s]$/, {
    message: 'baseUrl must be an https URL with no trailing slash',
  })
  baseUrl!: string;

  /** The organisation the broker user signs in to (Integral's `org`). */
  @trim() @IsString() @MinLength(1) @MaxLength(100) loginOrg!: string;

  @trim() @IsString() @MinLength(1) @MaxLength(100) username!: string;

  /** The login password. Send it only to set or change it. */
  @IsOptional() @IsString() @MinLength(1) @MaxLength(400) password?: string;

  /** The base32 seed of the broker user's authenticator. Send it only to set or change it. */
  @IsOptional() @IsString() @MinLength(1) @MaxLength(200) totpSecret?: string;

  /** Whether crediting may use this connection. Saving credentials never turns it on by itself. */
  @IsBoolean() enabled!: boolean;
}
