import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';
import { ApiError } from '../../common/db/pg-errors';
import { sessionOf, type ActiveSessionOrNull } from './session-types';

/**
 * The signed-in session, for a controller that needs to know who is acting.
 *
 * Throws rather than returning null: a handler that asked for the session on a route with no
 * session guard would otherwise receive `undefined` and attribute the action to nobody.
 */
export const CurrentSession = createParamDecorator((_data: unknown, ctx: ExecutionContext) => {
  const session: ActiveSessionOrNull = sessionOf(ctx.switchToHttp().getRequest<Request>());
  if (!session) throw new ApiError(401, 'NOT_SIGNED_IN', 'Please sign in.');
  return session;
});
