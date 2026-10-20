import { IsIn, IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';
import { Transform } from 'class-transformer';

/** Trims, and turns a value that is only whitespace into one `MinLength` will refuse. */
const trim = () => Transform(({ value }) => (typeof value === 'string' ? value.trim() : value));

/** One part of an Integral ledger. `/` separates the parts of the key, so it is never allowed. */
const LEDGER_PART = /^[A-Za-z0-9_.-]{1,64}$/;
const LEDGER_MESSAGE = 'must be 1 to 64 letters, digits, dot, dash or underscore';

export class CreateCustomerDto {
  /** Why — required only when a second person has to approve the change. */
  @IsOptional() @trim() @IsString() @MaxLength(1000) reason?: string;

  @trim() @IsString() @MinLength(1) @MaxLength(200) name!: string;

  /**
   * The Integral provider (broker) organisation of the ledger deposits are credited to.
   * @example INTDIGI11
   */
  @trim()
  @IsString()
  @Matches(LEDGER_PART, { message: `ledgerProvider ${LEDGER_MESSAGE}` })
  ledgerProvider!: string;

  /**
   * The Integral customer organisation (`cptyOrg`).
   * @example ROOROO
   */
  @trim()
  @IsString()
  @Matches(LEDGER_PART, { message: `ledgerCptyOrg ${LEDGER_MESSAGE}` })
  ledgerCptyOrg!: string;

  /**
   * The Integral legal entity (`cptyAccount`): the ledger that holds the balance.
   * @example UATTEST1
   */
  @trim()
  @IsString()
  @Matches(LEDGER_PART, { message: `ledgerCptyAccount ${LEDGER_MESSAGE}` })
  ledgerCptyAccount!: string;

  @IsOptional() @trim() @IsString() @MaxLength(1000) note?: string;
}

/**
 * Every field optional, but `CustomersService` refuses a body that changes nothing — an empty
 * patch would write a `customer.change_log` row recording that nothing happened.
 *
 * The ledger may be corrected, and each change is in the change log with its previous value.
 * Once a deposit has been matched to the ledger it cannot change (409 `LEDGER_IN_USE`): those
 * deposits carry it.
 */
export class UpdateCustomerDto {
  /** Why — required only when a second person has to approve the change. */
  @IsOptional() @trim() @IsString() @MaxLength(1000) reason?: string;
  @IsOptional() @trim() @IsString() @MinLength(1) @MaxLength(200) name?: string;
  @IsOptional()
  @trim()
  @IsString()
  @Matches(LEDGER_PART, { message: `ledgerProvider ${LEDGER_MESSAGE}` })
  ledgerProvider?: string;
  @IsOptional()
  @trim()
  @IsString()
  @Matches(LEDGER_PART, { message: `ledgerCptyOrg ${LEDGER_MESSAGE}` })
  ledgerCptyOrg?: string;
  @IsOptional()
  @trim()
  @IsString()
  @Matches(LEDGER_PART, { message: `ledgerCptyAccount ${LEDGER_MESSAGE}` })
  ledgerCptyAccount?: string;
  @IsOptional() @trim() @IsString() @MaxLength(1000) note?: string;
  /** `customer.dict_customer_status`. Only ACTIVE may be credited. */
  @IsOptional() @IsIn(['ACTIVE', 'SUSPENDED', 'CLOSED']) status?: 'ACTIVE' | 'SUSPENDED' | 'CLOSED';
}
