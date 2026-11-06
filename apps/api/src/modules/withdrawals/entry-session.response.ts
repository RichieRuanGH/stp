/** One currency of the customer's account. Amounts are decimal strings. */
export class CurrencyFiguresResponse {
  readonly currency!: string;
  readonly roorooBalance!: string;
  /** What RooRooEx says the customer can use. */
  readonly roorooAvailable!: string;
  /** What unfinished withdrawals of this customer have already claimed. */
  readonly reserved!: string;
  /** The most that may be withdrawn now: available less reserved, never below zero. */
  readonly withdrawable!: string;
  /** When RooRooEx was asked. */
  readonly asOf!: string;
}

export class EntrySessionResponse {
  /** Proof of holding the lock. Send it as `X-Entry-Session` when saving. */
  readonly sessionToken!: string;
  /** The lock lapses here unless renewed. */
  readonly expiresAt!: string;
  /** The lock cannot be held past this, however often it is renewed. */
  readonly hardExpiresAt!: string;
  readonly figures!: CurrencyFiguresResponse[];
}

export class EntryLeaseResponse {
  readonly expiresAt!: string;
  readonly hardExpiresAt!: string;
}

export class EntryLockResponse {
  readonly customerId!: string;
  readonly heldByName!: string;
  readonly acquiredAt!: string;
  readonly renewedAt!: string;
}

export class EntryLocksResponse {
  readonly locks!: EntryLockResponse[];
}
