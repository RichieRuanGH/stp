import {
  applyDecorators,
  CanActivate,
  Inject,
  Injectable,
  SetMetadata,
  type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ApiExtension } from '@nestjs/swagger';
import type { Request } from 'express';
import { APP_CONFIG, type AppConfig } from '../../config/app-config';
import { ApiError } from '../../common/db/pg-errors';
import { AuthService } from './auth.service';
import { SESSION } from './session-types';

/** Marks the handful of routes that are reachable without a session: login and health. */
export const PUBLIC_ROUTE = 'stpPublicRoute';

/**
 * The OpenAPI extension `@Public()` also sets, so the API document marks exactly the routes
 * this guard lets through without a session. `common/http/openapi.ts` turns it into
 * `security: []`. Set by the same decorator the guard reads, so the two cannot disagree.
 */
export const PUBLIC_OPENAPI_EXTENSION = 'x-stp-public';

/**
 * Marks the routes a user on a temporary password may still use: who am I, sign out, and change
 * the password. Everything else answers 403 `PASSWORD_CHANGE_REQUIRED` until they have.
 */
export const ALLOW_PASSWORD_CHANGE = 'stpAllowPasswordChange';
export const AllowPasswordChange = () => SetMetadata(ALLOW_PASSWORD_CHANGE, true);

export const Public = () =>
  applyDecorators(SetMetadata(PUBLIC_ROUTE, true), ApiExtension(PUBLIC_OPENAPI_EXTENSION, true));

/** Marks the routes that authenticate by a provider's signature instead of a session. */
export const WEBHOOK_ROUTE = 'stpWebhookRoute';

/** The OpenAPI extension `@Webhook()` sets, so the document leaves out the CSRF header for it. */
export const WEBHOOK_OPENAPI_EXTENSION = 'x-stp-webhook';

/**
 * A provider's push: no session cookie and no `X-Requested-With`.
 *
 * Both exist to defend a BROWSER session (a cross-site page making the user's browser act). A
 * provider's server sends neither a cookie nor a custom header, so neither can apply. The
 * credential is the signature, which the handler must check before it does anything else: using
 * this decorator without doing so makes the route open to anyone.
 */
export const Webhook = () =>
  applyDecorators(
    SetMetadata(WEBHOOK_ROUTE, true),
    SetMetadata(PUBLIC_ROUTE, true),
    ApiExtension(PUBLIC_OPENAPI_EXTENSION, true),
    ApiExtension(WEBHOOK_OPENAPI_EXTENSION, true),
  );

/** Methods that change nothing, and so need no `X-Requested-With`. Shared with the API document. */
export const CSRF_EXEMPT_METHODS: readonly string[] = ['GET', 'HEAD', 'OPTIONS'];

/** The header every other method must carry. A cross-site form cannot set one. */
export const CSRF_HEADER = 'X-Requested-With';

/**
 * Every request carries a valid session, except where `@Public()` says otherwise.
 *
 * `CLAUDE.md`: "Every endpoint except login and health has the session guard." It is applied
 * globally rather than per controller, so a new endpoint is protected by default and opting out
 * is a visible decorator rather than a forgotten import.
 *
 * State-changing requests also need `X-Requested-With`. The session cookie is `SameSite=Strict`,
 * which already blocks the cross-site form post; the header is the second lock, and it is one a
 * cross-site form cannot set at all.
 */
@Injectable()
export class SessionGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly auth: AuthService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<Request>();

    /**
     * The CSRF check runs BEFORE the public-route exit, and that order is the whole point.
     *
     * It used to run last, so `POST /auth/login` — the one state-changing route that is
     * `@Public()` — had no protection at all. A page on another site could make a victim's
     * browser sign in as the ATTACKER, and everything the victim then did would happen in the
     * attacker's account, where the attacker can read it. `SameSite=Strict` does not help
     * here: it governs cookies being SENT, and signing in is a request that SETS one.
     *
     * `@Public()` means "no session required". It never meant "no CSRF protection".
     *
     * A `@Webhook()` route is exempt from this check, and only this check: see `Webhook`.
     */
    const isWebhook = this.reflector.getAllAndOverride<boolean>(WEBHOOK_ROUTE, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!isWebhook && !CSRF_EXEMPT_METHODS.includes(req.method) && !req.header(CSRF_HEADER)) {
      throw new ApiError(
        403,
        'CSRF_HEADER_MISSING',
        'This request is missing the X-Requested-With header.',
      );
    }

    const isPublic = this.reflector.getAllAndOverride<boolean>(PUBLIC_ROUTE, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const token = (req.cookies as Record<string, string> | undefined)?.[
      this.config.sessionCookieName
    ];
    if (!token) throw new ApiError(401, 'NOT_SIGNED_IN', 'Please sign in.');

    const session = await this.auth.validateSession(token);
    if (!session)
      throw new ApiError(401, 'NOT_SIGNED_IN', 'Your session has ended. Sign in again.');

    if (session.mustChangePassword) {
      const allowed = this.reflector.getAllAndOverride<boolean>(ALLOW_PASSWORD_CHANGE, [
        context.getHandler(),
        context.getClass(),
      ]);
      if (!allowed) {
        throw new ApiError(
          403,
          'PASSWORD_CHANGE_REQUIRED',
          'You are on a temporary password. Change it before doing anything else.',
        );
      }
    }

    (req as Request & Record<string, unknown>)[SESSION] = session;
    return true;
  }
}
