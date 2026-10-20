import { applyDecorators } from '@nestjs/common';
import { ApiResponse } from '@nestjs/swagger';
import { ErrorResponse } from './error-response';

/**
 * Documents the error answers a route can give, one status at a time, each with the codes it
 * may carry. The body is always `ErrorResponse`.
 *
 *   @ApiErrors({ 409: '`DUPLICATE_TRANSACTION_ID`: …', 422: '`DEPOSIT_NOT_UNDERSTOOD`: …' })
 */
export function ApiErrors(errors: Readonly<Record<number, string>>): MethodDecorator {
  return applyDecorators(
    ...Object.entries(errors).map(([status, description]) =>
      ApiResponse({ status: Number(status), description, type: ErrorResponse }),
    ),
  );
}

/** The answers every signed-in route can give, in the words the guards use. */
export const SIGNED_IN_ERRORS = {
  401: '`NOT_SIGNED_IN`: no session, or it has ended.',
  403: '`PERMISSION_DENIED` (also an `ACCESS_DENIED` audit event), or `CSRF_HEADER_MISSING` on a write.',
} as const;

export const VALIDATION_ERROR = {
  400: '`VALIDATION_FAILED`: the wrong shape, an undeclared field or parameter, or a malformed id.',
} as const;
