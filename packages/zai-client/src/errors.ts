/**
 * Errors the client throws. None carries a credential, a token or a request body: they reach
 * logs and the console. What Zai said (`errors`) is kept because it is how a caller tells a
 * validation failure from a missing record.
 */

/** Zai answered with a non-2xx status. */
export class ZaiApiError extends Error {
  override readonly name = 'ZaiApiError';

  constructor(
    readonly status: number,
    readonly method: string,
    /** The path called, without host or query string. */
    readonly path: string,
    /** Zai's `errors` field as sent: a string, or an object of field → messages. */
    readonly errors: unknown,
  ) {
    super(`Zai ${method} ${path} answered ${status}: ${describe(errors)}`);
  }

  /** 4xx means the request is wrong; resending it unchanged will not help. */
  get isClientError(): boolean {
    return this.status >= 400 && this.status < 500;
  }

  /** 5xx and 429: Zai may succeed later. A POST may still have been applied. */
  get isRetryable(): boolean {
    return this.status >= 500 || this.status === 429;
  }
}

/** No answer: the connection failed or the call timed out. A write may or may not have landed. */
export class ZaiNetworkError extends Error {
  override readonly name = 'ZaiNetworkError';

  constructor(
    readonly method: string,
    readonly path: string,
    readonly timedOut: boolean,
  ) {
    super(`Zai ${method} ${path} ${timedOut ? 'timed out' : 'could not be reached'}`);
  }
}

/** The token endpoint refused the credentials or answered something unusable. */
export class ZaiAuthError extends Error {
  override readonly name = 'ZaiAuthError';

  constructor(
    message: string,
    readonly status: number | null,
  ) {
    super(message);
  }
}

function describe(errors: unknown): string {
  if (typeof errors === 'string') return errors;
  if (errors === undefined || errors === null) return 'no detail';
  try {
    return JSON.stringify(errors).slice(0, 300);
  } catch {
    return 'unreadable detail';
  }
}
