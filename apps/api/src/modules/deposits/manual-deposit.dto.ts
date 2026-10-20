import { EXTERNAL_TRANSACTION_ID } from '@stp/rooroo-ex-client';
import {
  IsIn,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';

/**
 * The body of `POST /deposits/manual`.
 *
 * It validates the SHAPE of the request and nothing else. Whether the amount is above zero,
 * whether the account fields fit their format, whether a crypto entry has its hash — none of
 * that is here, and the omission is deliberate.
 *
 * Two different kinds of bad input need two different answers:
 *
 *   - A MALFORMED REQUEST (an amount sent as a number, a field nobody declared) is a broken
 *     client, not something a person did. 400, nothing stored.
 *   - A FAILED ATTEMPT (an amount of zero, a mistyped account number) is something an operator
 *     tried. Richie, 2026-10-08: keep the record. It becomes PARSE_FAILED with the original
 *     message and a `raw.adaptor_error` row saying why.
 *
 * Validating business rules here would turn every failed attempt into the first kind and
 * silently throw away the record Richie asked for. So the adaptor and the database stay the
 * judges of content, and this only asks "is this a request at all".
 *
 * Lengths are bounded so a huge body cannot reach the adaptor or the database.
 */
export class ManualDepositDto {
  @IsIn(['FIAT', 'CRYPTO']) rail!: 'FIAT' | 'CRYPTO';

  /**
   * The duplicate key on MANUAL, and the external transaction id sent to RooRooEx when the deposit
   * is credited. Stored as entered; compared without regard to case. Letters, digits, underscore,
   * dot and hyphen only, up to 64: a number that cannot be sent to Integral as it is would be a
   * deposit that can never be credited.
   */
  @IsString()
  @Matches(EXTERNAL_TRANSACTION_ID, {
    message:
      'transactionId must be 1 to 64 letters, digits, underscore, dot or hyphen (it is sent to RooRooEx as the external transaction id)',
  })
  transactionId!: string;

  /**
   * A STRING, never a number. `numeric(38,18)` outgrows a JavaScript number, and a value that
   * arrived as one has already lost precision before any check could run — so the type is the
   * check, and the amount's VALUE is the adaptor's business.
   */
  @IsString() @MaxLength(60) amount!: string;

  @IsString() @MinLength(1) @MaxLength(50) currency!: string;

  @IsISO8601() occurredAt!: string;

  /**
   * The sender's account, chosen from the whitelist instead of typed: the API fills the sender's
   * institution code and account number (fiat) or network, address and memo (crypto) from that
   * entry, so a browser never needs the full account number. Give this OR the sender account
   * fields, not both. The entry must be ACTIVE and of the deposit's kind.
   */
  @IsOptional() @IsUUID() whitelistEntryId?: string;

  @IsOptional() @IsString() @MaxLength(60) feeAmount?: string;
  @IsOptional() @IsString() @MaxLength(500) reference?: string;
  @IsOptional() @IsString() @MaxLength(1000) note?: string;

  /**
   * Why — for the person who approves, when manual entries need one. Not part of the entry: it is
   * taken off before the entry is stored, so it never reaches the original message or the
   * idempotency comparison.
   */
  @IsOptional() @IsString() @MaxLength(1000) reason?: string;

  // --- FIAT ---------------------------------------------------------------------------
  @IsOptional() @IsString() @MaxLength(200) senderAccountName?: string;
  /**
   * The sender's institution identifier (BSB, sort code, routing number, BIC…), as typed.
   * With `senderAccountNumber`, both or neither. The database normalises and checks it.
   */
  @IsOptional() @IsString() @MaxLength(40) senderInstitutionCode?: string;
  /** The sender's account number at that institution, as typed. */
  @IsOptional() @IsString() @MaxLength(60) senderAccountNumber?: string;
  @IsOptional() @IsString() @MaxLength(200) receivingAccount?: string;

  // --- CRYPTO -------------------------------------------------------------------------
  @IsOptional() @IsString() @MaxLength(50) network?: string;
  @IsOptional() @IsString() @MaxLength(200) txHash?: string;
  @IsOptional() @IsString() @MaxLength(200) senderAddress?: string;
  @IsOptional() @IsString() @MaxLength(100) memoTag?: string;
  @IsOptional() @IsString() @MaxLength(200) receivingAddress?: string;
}
