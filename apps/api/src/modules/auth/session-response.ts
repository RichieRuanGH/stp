import type { SessionUser } from './auth.service';

/**
 * The session as the API reports it. Documentation classes: Swagger reads classes, and the
 * service's own types are interfaces. `implements` keeps the two from drifting apart.
 */
export class SessionUserResponse implements SessionUser {
  readonly userId!: string;
  /** Lower-case login name. */
  readonly username!: string;
  readonly displayName!: string;
}

export class SessionResponse {
  readonly user!: SessionUserResponse;
  /** `iam.permission.permission_code` for every role the user holds, e.g. `DEPOSIT_VIEW`. */
  readonly permissions!: string[];
  /** `iam.role.role_code` of every role the user holds: `ADMIN`, `OPERATOR` or `VIEWER`. */
  readonly roles!: string[];
  /** True on a temporary password: change it before anything else works. */
  readonly mustChangePassword!: boolean;
}

export class LogoutResponse {
  readonly ok!: true;
}

export class ChangePasswordResponse {
  readonly ok!: true;
}
