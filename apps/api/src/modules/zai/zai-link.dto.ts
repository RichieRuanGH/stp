import { Transform } from 'class-transformer';
import {
  IsEmail,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';

const trim = () => Transform(({ value }) => (typeof value === 'string' ? value.trim() : value));

/** A Zai user id: what Zai accepts in a path, with no spaces or slashes. */
const ZAI_ID = /^[A-Za-z0-9._:-]+$/;
const ZAI_ID_MESSAGE = 'must be a Zai id: letters, digits and . _ : - only';

/** Create a Zai user for a customer: the fields Zai requires of a pay-in user. */
export class CreateZaiUserDto {
  @IsUUID() customerId!: string;
  @trim() @IsEmail() @MaxLength(254) email!: string;
  @trim() @IsString() @MinLength(1) @MaxLength(100) firstName!: string;
  @trim() @IsString() @MinLength(1) @MaxLength(100) lastName!: string;
  /** ISO 3166-1 alpha-3. Default `AUS`. */
  @IsOptional()
  @trim()
  @Matches(/^[A-Z]{3}$/, { message: 'country must be a three-letter ISO code such as AUS' })
  country?: string;
}

/** Look up a Zai user before linking it. Writes nothing. */
export class LookupZaiUserDto {
  @IsUUID() customerId!: string;
  @trim()
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  @Matches(ZAI_ID, { message: `zaiUserId ${ZAI_ID_MESSAGE}` })
  zaiUserId!: string;
}

/** Link a customer to a Zai user that already exists. */
export class LinkZaiUserDto {
  @IsUUID() customerId!: string;
  @trim()
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  @Matches(ZAI_ID, { message: `zaiUserId ${ZAI_ID_MESSAGE}` })
  zaiUserId!: string;
  /** Needed only when the user has more than one wallet. */
  @IsOptional()
  @trim()
  @IsString()
  @MaxLength(100)
  @Matches(ZAI_ID, { message: `walletAccountId ${ZAI_ID_MESSAGE}` })
  walletAccountId?: string;
}

export class UnlinkedCustomersQuery {
  @IsOptional() @trim() @IsString() @MaxLength(100) search?: string;
}
