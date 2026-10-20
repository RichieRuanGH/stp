/**
 * The result of signing in to Integral with the saved connection.
 *
 * Never contains the session token, the password or a one-time code: only whether it worked, when
 * the new session expires, and — if it did not — Integral's own words for why.
 */
export class RooRooLoginCheckResponse {
  readonly ok!: boolean;
  /** Why it failed, with Integral's `status` and `errorCode` where it gave them. Null on success. */
  readonly reason!: string | null;
  /** When the session obtained expires. Null on failure. */
  readonly expiresAt!: string | null;
  readonly checkedAt!: string;
}
