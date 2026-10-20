export class UserRoleResponse {
  readonly roleId!: string;
  readonly code!: string;
  readonly name!: string;
}

export class UserResponse {
  readonly userId!: string;
  readonly username!: string;
  readonly displayName!: string;
  readonly email!: string | null;
  readonly status!: 'ACTIVE' | 'DISABLED';
  readonly roles!: UserRoleResponse[];
  /** True while they are on a one-time password and must change it. */
  readonly mustChangePassword!: boolean;
  /** The last time they signed in; null if never. */
  readonly lastSignIn!: string | null;
  /** Requests about this user still waiting for a second person. */
  readonly pendingRequests!: number;
  readonly createdAt!: string;
}

export class UserListResponse {
  readonly rows!: UserResponse[];
  readonly total!: number;
}

/**
 * What a change to a user came to. With `requestId` (and `status: PENDING`) it was only asked for
 * and nothing has changed yet. Without, it was made: a new user or a reset login carries the
 * one-time password here — shown once, stored only as a hash.
 */
export class RequestOpenedResponse {
  readonly requestId?: string;
  readonly status?: 'PENDING';
  readonly userId?: string;
  readonly username?: string;
  readonly role?: string;
  readonly temporaryPassword?: string;
}
