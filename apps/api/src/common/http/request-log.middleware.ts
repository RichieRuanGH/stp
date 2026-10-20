import { Injectable, Logger, type NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { requestIdOf } from './request-id.middleware';

/**
 * One line per request: method, path, status, duration, request id.
 *
 * The guide section 10 asks for this, and until now the API logged nothing per request — a 500
 * in someone's browser had a request id in its body and nothing anywhere to match it to.
 *
 * Logged on `finish`, so the status and the duration are the real ones. The query string is
 * deliberately left out: it carries an operator's search terms, which can be a customer's name.
 *
 * The guide names `nestjs-pino` for JSON logs. This is Nest's own logger instead — one fewer
 * dependency for now, and the line carries the same fields. Swapping it is a change in this
 * file alone.
 */
@Injectable()
export class RequestLogMiddleware implements NestMiddleware {
  private readonly log = new Logger('Http');

  use(req: Request, res: Response, next: NextFunction): void {
    const started = Date.now();
    res.on('finish', () => {
      const line = {
        requestId: requestIdOf(req),
        method: req.method,
        path: req.path,
        status: res.statusCode,
        ms: Date.now() - started,
      };
      // 5xx is this service's fault and needs a person; 4xx is an answer, not a failure.
      if (res.statusCode >= 500) this.log.error(line);
      else this.log.log(line);
    });
    next();
  }
}
