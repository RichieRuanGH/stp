import { Injectable, type NestMiddleware } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

/** Where the request id lives on the request object, for everything downstream to read. */
export const REQUEST_ID = 'stpRequestId';

/**
 * Gives every request an id, and puts it on the response.
 *
 * The guide section 10: "every log line carries `requestId`". It is also what the error shape
 * returns to the caller (section 9) and what `audit.event_log.request_id` records — so one id
 * ties a 500 in someone's browser to the log line and the audit row behind it.
 *
 * An incoming `X-Request-Id` is honoured so a trace survives a proxy, but only if it looks
 * like one: an unbounded header value would end up in the audit table and in log lines.
 */
@Injectable()
export class RequestIdMiddleware implements NestMiddleware {
  use(req: Request, res: Response, next: NextFunction): void {
    const incoming = req.header('x-request-id');
    const id = incoming && /^[\w.-]{1,128}$/.test(incoming) ? incoming : randomUUID();
    (req as Request & Record<string, unknown>)[REQUEST_ID] = id;
    res.setHeader('x-request-id', id);
    next();
  }
}

/** The request id, or a placeholder if the middleware did not run (only possible in tests). */
export function requestIdOf(req: unknown): string {
  const value = (req as Record<string, unknown> | null)?.[REQUEST_ID];
  return typeof value === 'string' ? value : 'no-request-id';
}
