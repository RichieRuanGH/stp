import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import {
  currentSession,
  signIn as apiSignIn,
  signOut as apiSignOut,
  type Session,
} from '../api/auth';
import { onUnauthorized } from '../api/http';

/**
 * The console's session.
 *
 * The session itself is an HttpOnly cookie the browser holds and this code cannot read — which
 * is the point: no script of ours and no script injected into our page can take it. What lives
 * here is only who the API says the caller is.
 *
 * On load the provider asks `GET /auth/me` once, so a reload lands back in the app instead of
 * on the login page. `loading` exists so the guard can wait for that answer rather than
 * bouncing a signed-in operator to the login screen for a frame.
 *
 * NO OTHER MODULE may read or write session state directly.
 */
export type SessionUser = {
  readonly userId: string;
  readonly username: string;
  readonly displayName: string;
};

type AuthContextValue = {
  readonly user: SessionUser | null;
  readonly permissions: readonly string[];
  /** Role codes the signed-in user holds, e.g. `ADMIN`. */
  readonly roles: readonly string[];
  /** True on a temporary password: the only thing to do is change it. */
  readonly mustChangePassword: boolean;
  /** Asks the API who the caller is again (after a password change). */
  readonly refresh: () => Promise<void>;
  /** True until the first `/auth/me` answer arrives. */
  readonly loading: boolean;
  readonly signIn: (username: string, password: string) => Promise<void>;
  readonly signOut: () => Promise<void>;
  /** Whether the signed-in user holds a permission, for hiding what they cannot do. */
  readonly can: (permission: string) => boolean;
};

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { readonly children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    void currentSession().then((found) => {
      if (cancelled) return;
      setSession(found);
      setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  /**
   * A 401 on any other call means the session the cookie refers to is gone.
   *
   * `/auth/me` is asked once, on load, so without this the console never learns that the server
   * closed the session underneath it — and `iam.security_policy` closes an idle one after 15
   * minutes, which is a coffee. Clearing the user here is all it takes: `RequireAuth` is already
   * watching, and sends them to the login page.
   */
  useEffect(() => onUnauthorized(() => setSession(null)), []);

  const signIn = useCallback(async (username: string, password: string) => {
    // Errors reach the login form, which shows the API's message. Swallowing them here would
    // leave the operator looking at a form that did nothing.
    setSession(await apiSignIn(username, password));
  }, []);

  const refresh = useCallback(async () => {
    setSession(await currentSession());
  }, []);

  const signOut = useCallback(async () => {
    await apiSignOut().catch(() => undefined);
    setSession(null);
  }, []);

  const value = useMemo(
    () => ({
      user: session?.user ?? null,
      permissions: session?.permissions ?? [],
      roles: session?.roles ?? [],
      mustChangePassword: session?.mustChangePassword ?? false,
      refresh,
      loading,
      signIn,
      signOut,
      can: (permission: string) => (session?.permissions ?? []).includes(permission),
    }),
    [session, loading, signIn, signOut, refresh],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const v = useContext(AuthContext);
  if (!v) throw new Error('useAuth must be used inside <AuthProvider>');
  return v;
}
