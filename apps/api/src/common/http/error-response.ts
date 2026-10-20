/** The one error shape every endpoint answers with. */
export class ErrorResponse {
  /**
   * Stable UPPER_SNAKE code. Branch on this, never on `message`.
   * @example DUPLICATE_TRANSACTION_ID
   */
  readonly code!: string;
  /** Safe to show an operator. Never carries database wording. */
  readonly message!: string;
  /** The same id as the `x-request-id` header, the logs and the audit trail. */
  readonly requestId!: string;
}
