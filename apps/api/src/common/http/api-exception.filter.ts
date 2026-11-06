import {
  Catch,
  HttpException,
  Logger,
  type ArgumentsHost,
  type ExceptionFilter,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { ApiError, mapDbError } from '../db/pg-errors';
import { requestIdOf } from './request-id.middleware';

/**
 * The one error shape, from the guide section 9:
 *
 *   { "code": "DUPLICATE_TRANSACTION_ID", "message": "...", "requestId": "..." }
 *
 * Codes are stable UPPER_SNAKE and messages are safe to show an operator. Anything this filter
 * does not recognise is logged with its stack and returned as 500 `INTERNAL_ERROR` carrying
 * only the request id — an unexpected error's message can hold a SQL fragment, a row id or a
 * value from someone's account, and none of that belongs in a browser.
 */
@Catch()
export class ApiExceptionFilter implements ExceptionFilter {
  private readonly log = new Logger('Http');

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const req = http.getRequest<Request>();
    const res = http.getResponse<Response>();
    const requestId = requestIdOf(req);

    const known = this.recognise(exception);
    if (known) {
      // Expected refusals are not failures of this service; logged at debug, not error.
      this.log.debug({ requestId, code: known.code, status: known.status }, known.message);
      res.status(known.status).json({
        code: known.code,
        message: known.message,
        requestId,
        ...(known.details ? { details: known.details } : {}),
      });
      return;
    }

    this.log.error({ requestId, err: exception }, 'unhandled error');
    res.status(500).json({
      code: 'INTERNAL_ERROR',
      message: 'Something went wrong. Quote the request id if you report this.',
      requestId,
    });
  }

  private recognise(e: unknown): ApiError | null {
    if (e instanceof ApiError) return e;

    // A database error that reached the controller without being mapped: still a business
    // answer, so it is mapped here rather than becoming a 500.
    const mapped = mapDbError(e);
    if (mapped) return mapped;

    if (e instanceof HttpException) {
      const status = e.getStatus();
      const body = e.getResponse();
      /**
       * `ValidationPipe` throws a BadRequestException whose body lists every field that failed.
       * Those messages are written for the person filling the form, so they are kept — but
       * flattened into the one shape rather than leaking Nest's own structure.
       */
      const message =
        typeof body === 'object' && body !== null && 'message' in body
          ? [(body as { message: unknown }).message].flat().join('; ')
          : e.message;
      return new ApiError(
        status,
        status === 400 ? 'VALIDATION_FAILED' : 'REQUEST_REFUSED',
        message,
      );
    }

    return null;
  }
}
