/**
 * The API's error shape, per developer-guide §9:
 *   { "code": "DUPLICATE_TRANSACTION_ID", "message": "...", "requestId": "..." }
 * Codes are stable UPPER_SNAKE; pages branch on `code`, never on `message`.
 */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly requestId: string | null = null,
    /** Facts the API gave to act on the refusal: who holds a lock, the figures behind a balance error. */
    readonly details: Readonly<Record<string, unknown>> | null = null,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export const isApiError = (e: unknown, code?: string): e is ApiError =>
  e instanceof ApiError && (code === undefined || e.code === code);
