import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
  ValidateIf,
} from 'class-validator';

const trim = () => Transform(({ value }) => (typeof value === 'string' ? value.trim() : value));

/**
 * A new whitelist entry.
 *
 * An entry is one of two kinds and the kinds do not mix — `ck_whitelist_fiat` and
 * `ck_whitelist_crypto` refuse a row carrying the other's columns. Enforced here as well, so a
 * body that mixes them is a 400 naming the field rather than a 422 naming a constraint.
 *
 * What is NOT validated here: the format of the institution code and the account number.
 * `customer.check_account_parts` is the authority and explains itself in plain words; a second
 * copy of the rule would drift from it — the way the console's SWIFT_ACCOUNT pattern already
 * did once.
 */
export class CreateWhitelistEntryDto {
  /** Why — required only when a second person has to approve the change. */
  @IsOptional() @trim() @IsString() @MaxLength(1000) reason?: string;

  @IsUUID() customerId!: string;

  @IsIn(['FIAT_ACCOUNT', 'CRYPTO_ADDRESS']) entryType!: 'FIAT_ACCOUNT' | 'CRYPTO_ADDRESS';

  /** What an operator calls this account in the list. */
  @trim() @IsString() @MinLength(1) @MaxLength(200) label!: string;

  /**
   * The assets (currencies) this account is whitelisted for. One entry is made for each, so a
   * bank account held in several assets has several entries, listed and switched off one by one.
   * Stored exactly as given (decisions.md §3). Not consulted when matching.
   */
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(30)
  @IsString({ each: true })
  @MinLength(1, { each: true })
  @MaxLength(50, { each: true })
  @Transform(({ value }) =>
    Array.isArray(value)
      ? value.map((v: unknown) => (typeof v === 'string' ? v.trim() : v))
      : value,
  )
  currencies!: string[];

  /**
   * Why this account is added although another customer already uses it. Required exactly then
   * (409 `ACCOUNT_SHARED` without it); ignored otherwise. Stored on the entry and audited.
   */
  @IsOptional() @trim() @IsString() @MaxLength(1000) sharedAccountReason?: string;

  @IsOptional() @trim() @IsString() @MaxLength(1000) note?: string;

  // --- FIAT_ACCOUNT ---------------------------------------------------------------------
  @ValidateIf((o: CreateWhitelistEntryDto) => o.entryType === 'FIAT_ACCOUNT')
  @IsOptional()
  @trim()
  @IsString()
  @MaxLength(200)
  accountName?: string;

  /**
   * The bank or institution identifier: BSB, sort code, routing number, BIC… As typed; the
   * database removes spaces and punctuation, upper-cases it and checks its format.
   * @example 062000
   */
  @ValidateIf((o: CreateWhitelistEntryDto) => o.entryType === 'FIAT_ACCOUNT')
  @trim()
  @IsString()
  @MinLength(1)
  @MaxLength(40)
  institutionCode?: string;

  /**
   * The account number at that institution (an IBAN fits). As typed; normalised and checked by
   * the database in the same way.
   * @example 10482231
   */
  @ValidateIf((o: CreateWhitelistEntryDto) => o.entryType === 'FIAT_ACCOUNT')
  @trim()
  @IsString()
  @MinLength(1)
  @MaxLength(60)
  accountNumber?: string;

  // --- CRYPTO_ADDRESS -------------------------------------------------------------------
  @ValidateIf((o: CreateWhitelistEntryDto) => o.entryType === 'CRYPTO_ADDRESS')
  @trim()
  @IsString()
  @MaxLength(200)
  address?: string;

  @ValidateIf((o: CreateWhitelistEntryDto) => o.entryType === 'CRYPTO_ADDRESS')
  @trim()
  @IsString()
  @MaxLength(50)
  network?: string;

  @ValidateIf((o: CreateWhitelistEntryDto) => o.entryType === 'CRYPTO_ADDRESS')
  @IsOptional()
  @trim()
  @IsString()
  @MaxLength(100)
  memoTag?: string;
}

/**
 * What may change after creation: the label, the note, and whether the entry is used.
 *
 * `entryType` is absent on purpose — it is frozen by `trg_whitelist_type_frozen` (decisions.md
 * §4). The account details are absent too: changing them is adding a different account, which
 * is a new entry and a disable of this one, and it keeps the history of what used to belong to
 * the customer.
 */
export class UpdateWhitelistEntryDto {
  /** Why — required only when a second person has to approve the change. */
  @IsOptional() @trim() @IsString() @MaxLength(1000) reason?: string;
  @IsOptional() @trim() @IsString() @MinLength(1) @MaxLength(200) label?: string;
  @IsOptional() @trim() @IsString() @MaxLength(1000) note?: string;
  @IsOptional() @IsIn(['ACTIVE', 'DISABLED']) status?: 'ACTIVE' | 'DISABLED';
  /** Required when re-enabling an entry for an account another customer now uses. */
  @IsOptional() @trim() @IsString() @MaxLength(1000) sharedAccountReason?: string;
}

/** Assets to add to an existing account: one new entry each, same customer, account and label. */
export class AddAssetsDto {
  @IsOptional() @trim() @IsString() @MaxLength(1000) reason?: string;
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(30)
  @IsString({ each: true })
  @MinLength(1, { each: true })
  @MaxLength(50, { each: true })
  @Transform(({ value }) =>
    Array.isArray(value)
      ? value.map((v: unknown) => (typeof v === 'string' ? v.trim() : v))
      : value,
  )
  currencies!: string[];
  @IsOptional() @trim() @IsString() @MaxLength(1000) sharedAccountReason?: string;
}

/** Which account a customer is about to add: asks who else already uses it. */
export class CheckWhitelistAccountDto {
  @IsUUID() customerId!: string;
  @IsIn(['FIAT_ACCOUNT', 'CRYPTO_ADDRESS']) entryType!: 'FIAT_ACCOUNT' | 'CRYPTO_ADDRESS';

  @ValidateIf((o: CheckWhitelistAccountDto) => o.entryType === 'FIAT_ACCOUNT')
  @trim()
  @IsString()
  @MinLength(1)
  @MaxLength(40)
  institutionCode?: string;

  @ValidateIf((o: CheckWhitelistAccountDto) => o.entryType === 'FIAT_ACCOUNT')
  @trim()
  @IsString()
  @MinLength(1)
  @MaxLength(60)
  accountNumber?: string;

  @ValidateIf((o: CheckWhitelistAccountDto) => o.entryType === 'CRYPTO_ADDRESS')
  @trim()
  @IsString()
  @MaxLength(200)
  address?: string;

  @ValidateIf((o: CheckWhitelistAccountDto) => o.entryType === 'CRYPTO_ADDRESS')
  @trim()
  @IsString()
  @MaxLength(50)
  network?: string;

  @ValidateIf((o: CheckWhitelistAccountDto) => o.entryType === 'CRYPTO_ADDRESS')
  @IsOptional()
  @trim()
  @IsString()
  @MaxLength(100)
  memoTag?: string;
}
