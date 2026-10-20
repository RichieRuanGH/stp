import {
  CanActivate,
  Inject,
  Injectable,
  SetMetadata,
  type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { AuditService } from '../../common/audit/audit.service';
import type { Database } from '../../common/db/db';
import { DATABASE } from '../../common/db/db';
import { ApiError } from '../../common/db/pg-errors';
import { withTx } from '../../common/db/with-tx';
import { requestIdOf } from '../../common/http/request-id.middleware';
import { sessionOf } from './session-types';

export const REQUIRED_PERMISSION = 'stpRequiredPermission';

/**
 * The permission an endpoint needs, from `iam.permission`. Given several, holding any ONE of them
 * is enough (the approval queue is for makers and approvers of several kinds alike).
 *
 * The guide section 11: "Every endpoint has `SessionGuard` + `@RequirePermission(...)` except
 * login and health. A test lists all routes and fails if one has no permission decorator."
 */
export const RequirePermission = (...permissions: [string, ...string[]]) =>
  SetMetadata(REQUIRED_PERMISSION, permissions);

@Injectable()
export class PermissionsGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Inject(DATABASE) private readonly db: Database,
    private readonly audit: AuditService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const required = this.reflector.getAllAndOverride<readonly string[]>(REQUIRED_PERMISSION, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!required || required.length === 0) return true;

    const req = context.switchToHttp().getRequest<Request>();
    const session = sessionOf(req);
    // No session on a route that needs a permission means SessionGuard did not run, which is a
    // wiring mistake rather than a user's problem.
    if (!session) throw new ApiError(401, 'NOT_SIGNED_IN', 'Please sign in.');

    if (required.some((p) => session.permissions.includes(p))) return true;

    /**
     * A refused action is recorded. `ACCESS_DENIED` exists in `audit.dict_event_type` for
     * exactly this, and a run of them is how an account being probed looks from the inside.
     */
    await withTx(this.db, (tx) =>
      this.audit.record(tx, {
        actor: {
          userId: session.user.userId,
          requestId: requestIdOf(req),
          sessionId: session.sessionId,
          clientIp: req.ip ?? null,
        },
        eventType: 'ACCESS_DENIED',
        outcome: 'DENIED',
        detail: { permission: required.join(' | '), method: req.method, path: req.path },
      }),
    );

    throw new ApiError(403, 'PERMISSION_DENIED', 'You do not have permission to do this.');
  }
}
