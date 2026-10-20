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
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export const isApiError = (e: unknown, code?: string): e is ApiError =>
  e instanceof ApiError && (code === undefined || e.code === code);
