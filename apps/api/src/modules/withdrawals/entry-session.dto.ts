import { IsBoolean, IsOptional, IsUUID } from 'class-validator';

export class StartEntrySessionDto {
  @IsUUID() customerId!: string;

  /**
   * Take the customer's lock from whoever holds it, in one step, instead of being refused. The
   * console sets it only after the operator has confirmed they are interrupting someone.
   */
  @IsOptional() @IsBoolean() takeOver?: boolean;
}

export class ListEntryLocksQuery {
  /** The caller's own session token, so their own lock is not reported as someone else's. */
  @IsOptional() @IsUUID() exceptSession?: string;
}
