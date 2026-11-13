import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';

const trim = () => Transform(({ value }) => (typeof value === 'string' ? value.trim() : value));

/** `https://…` with no trailing slash: the shape the database insists on too. */
const HTTPS_URL = /^https:\/\/\S+[^/\s]$/;
const URL_MESSAGE = 'must be an https URL with no trailing slash';

/**
 * A Zai credential, as the console adds it.
 *
 * The three credentials (`clientId`, `clientSecret`, `scope`) are sealed before storage and are
 * never returned. The client secret is stored exactly as typed; the client id and the scope are
 * trimmed, because a stray space from a copy and paste is the likeliest reason they fail. The
 * addresses must be sent: the console fills in each environment's defaults for the operator to
 * keep or change, but nothing here supplies one, and `environment` is only a label.
 */
export class AddZaiCredentialDto {
  /** Tells the credentials apart in the list. Unique, ignoring case. */
  @trim() @IsString() @MinLength(1) @MaxLength(100) name!: string;

  /** Which Zai this credential is for. A label: it does not choose any address. */
  @IsIn(['PRODUCTION', 'PRELIVE']) environment!: 'PRODUCTION' | 'PRELIVE';

  /** Zai's token endpoint, the one the credentials are exchanged at. */
  @trim() @IsString() @Matches(HTTPS_URL, { message: `tokenUrl ${URL_MESSAGE}` }) tokenUrl!: string;

  /** The core API (users, wallet accounts, items, transactions). */
  @trim()
  @IsString()
  @Matches(HTTPS_URL, { message: `coreApiUrl ${URL_MESSAGE}` })
  coreApiUrl!: string;

  /** The platform API (virtual accounts, PayIDs, webhooks). */
  @trim()
  @IsString()
  @Matches(HTTPS_URL, { message: `platformApiUrl ${URL_MESSAGE}` })
  platformApiUrl!: string;

  @trim() @IsString() @MinLength(1) @MaxLength(400) clientId!: string;

  /** Never trimmed or altered. */
  @IsString() @MinLength(1) @MaxLength(400) clientSecret!: string;

  @trim() @IsString() @MinLength(1) @MaxLength(1000) scope!: string;

  /** Switch it on straight away, replacing the one in use. Default: leave it off. */
  @IsOptional() @IsBoolean() enable?: boolean;
}
