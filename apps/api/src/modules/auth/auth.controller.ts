import { Body, Controller, Get, HttpCode, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { APP_CONFIG, type AppConfig } from '../../config/app-config';
import { Inject } from '@nestjs/common';
import { requestIdOf } from '../../common/http/request-id.middleware';
import { AuthService } from './auth.service';
import { CurrentSession } from './current-session.decorator';
import { AllowPasswordChange, Public } from './session.guard';
import type { ActiveSession } from './auth.service';
import { ApiCreatedResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiErrors, SIGNED_IN_ERRORS, VALIDATION_ERROR } from '../../common/http/api-docs';
import { ChangePasswordDto, LoginDto } from './login.dto';
import { ChangePasswordResponse, LogoutResponse, SessionResponse } from './session-response';

@ApiTags('Auth')
@Controller('api/v1/auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /**
   * Signs in and sets the session cookie.
   *
   * `@Public()` because this is one of the two routes that cannot require a session. The
   * cookie is `HttpOnly` so no script can read it, `SameSite=Strict` so it is not sent from
   * another site, and `Secure` outside development — on plain http in development the browser
   * would otherwise drop it and nothing would work.
   */
  @Public()
  @Post('login')
  @ApiOperation({
    operationId: 'signIn',
    summary: 'Sign in',
    description:
      'Sets the session cookie (HttpOnly, SameSite=Strict, Secure in production); the token is ' +
      'never in the body. A wrong password, an unknown or disabled user and a locked account ' +
      'all answer the same 401, so the answer cannot be used to probe for usernames.',
  })
  @ApiCreatedResponse({
    type: SessionResponse,
    headers: { 'Set-Cookie': { description: 'The session cookie.', schema: { type: 'string' } } },
  })
  @ApiErrors({
    ...VALIDATION_ERROR,
    401: '`SIGN_IN_FAILED`.',
    403: '`CSRF_HEADER_MISSING`.',
  })
  async login(
    @Body() body: LoginDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.auth.login(
      {
        username: body.username,
        password: body.password,
        clientIp: req.ip ?? '0.0.0.0',
        userAgent: req.header('user-agent'),
      },
      requestIdOf(req),
    );

    res.cookie(this.config.sessionCookieName, result.token, {
      httpOnly: true,
      sameSite: 'strict',
      secure: this.config.nodeEnv === 'production',
      path: '/',
    });

    // The token is never in the body: it is the cookie, and a body copy would end up in logs,
    // in a screenshot, or in someone's browser history through a URL.
    return {
      user: result.user,
      permissions: result.permissions,
      roles: result.roles,
      mustChangePassword: result.mustChangePassword,
    };
  }

  @AllowPasswordChange()
  @Post('logout')
  @ApiOperation({
    operationId: 'signOut',
    summary: 'Sign out',
    description: 'Ends the session (`end_reason = LOGOUT`) and clears the cookie.',
  })
  @ApiCreatedResponse({ type: LogoutResponse })
  @ApiErrors(SIGNED_IN_ERRORS)
  async logout(
    @CurrentSession() session: ActiveSession,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    await this.auth.logout(session.sessionId, requestIdOf(req));
    res.clearCookie(this.config.sessionCookieName, { path: '/' });
    return { ok: true };
  }

  /** Who the caller is. The console asks on load, to decide between the app and the login page. */
  @AllowPasswordChange()
  @Get('me')
  @ApiOperation({
    operationId: 'currentSession',
    summary: 'Who the caller is',
    description:
      'The console asks on load. Each signed-in request restarts the idle clock; a session past ' +
      'its idle or absolute limit, or whose user was disabled, is ended and answers 401.',
  })
  @ApiOkResponse({ type: SessionResponse })
  @ApiErrors({ 401: SIGNED_IN_ERRORS[401] })
  async me(@CurrentSession() session: ActiveSession) {
    return {
      user: session.user,
      permissions: session.permissions,
      roles: session.roles,
      mustChangePassword: session.mustChangePassword,
    };
  }

  /** The caller changes their own password. Also the way out of a temporary one. */
  @AllowPasswordChange()
  @Post('change-password')
  @HttpCode(200)
  @ApiOperation({
    operationId: 'changePassword',
    summary: 'Change your own password',
    description:
      'Needs the current password. The new one must be 10 to 20 characters (at least the security ' +
      "policy's minimum) with an upper-case letter, a lower-case letter and a special character, " +
      'and differ from the current one. Clears the "must change" flag of a temporary password.',
  })
  @ApiOkResponse({ type: ChangePasswordResponse })
  @ApiErrors({
    ...VALIDATION_ERROR,
    ...SIGNED_IN_ERRORS,
    400: '`CURRENT_PASSWORD_WRONG`, `PASSWORD_TOO_WEAK` (length or character classes) or `PASSWORD_UNCHANGED`.',
  })
  async changePassword(
    @Body() body: ChangePasswordDto,
    @CurrentSession() session: ActiveSession,
    @Req() req: Request,
  ) {
    await this.auth.changePassword(session, body, requestIdOf(req));
    return { ok: true as const };
  }
}
