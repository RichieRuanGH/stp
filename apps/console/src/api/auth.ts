import { api } from './http';

export type SessionUser = {
  readonly userId: string;
  readonly username: string;
  readonly displayName: string;
};

export type Session = {
  readonly user: SessionUser;
  readonly permissions: readonly string[];
  /** Role codes the user holds: `ADMIN`, `OPERATOR`, `VIEWER`. */
  readonly roles: readonly string[];
  /** True on a temporary password: change it before anything else works. */
  readonly mustChangePassword: boolean;
};

/** Changes the signed-in user's own password. Also the way out of a temporary one. */
export async function changePassword(currentPassword: string, newPassword: string): Promise<void> {
  await api.post<{ ok: true }>('/api/v1/auth/change-password', { currentPassword, newPassword });
}

/** Sets the session cookie. The token is never in the response body, by design. */
export async function signIn(username: string, password: string): Promise<Session> {
  return api.post<Session>('/api/v1/auth/login', { username, password });
}

export async function signOut(): Promise<void> {
  await api.post<{ ok: boolean }>('/api/v1/auth/logout');
}

/**
 * Who the caller is, or null when there is no session.
 *
 * Called once on load so a reload lands back in the app rather than on the login page — the
 * session lives in an HttpOnly cookie the console cannot read, so asking the API is the only
 * way to know.
 */
export async function currentSession(): Promise<Session | null> {
  try {
    return await api.get<Session>('/api/v1/auth/me');
  } catch {
    return null;
  }
}
