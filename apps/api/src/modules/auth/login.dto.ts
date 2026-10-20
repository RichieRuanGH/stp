import { IsString, MaxLength, MinLength } from 'class-validator';

/**
 * The sign-in body.
 *
 * Bounded, not shaped: a username rule here would disagree with `iam.user_account` the first
 * time that changes. The length caps exist so a huge body cannot reach argon2.
 */
export class LoginDto {
  @IsString() @MinLength(1) @MaxLength(100) username!: string;
  @IsString() @MinLength(1) @MaxLength(400) password!: string;
}

/** A user changing their own password. */
export class ChangePasswordDto {
  @IsString() @MinLength(1) @MaxLength(400) currentPassword!: string;
  /** The minimum length is the security policy's, checked in the service. */
  @IsString() @MinLength(1) @MaxLength(400) newPassword!: string;
}
