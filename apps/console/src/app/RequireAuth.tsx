import type { ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from './auth-state';

/**
 * Route guard over the session.
 *
 * It shapes the NAVIGATION FLOW — nothing reaches the console without a session — and enforces
 * NO SECURITY. The real authorisation is server-side: every endpoint carries a session guard
 * and a `@RequirePermission(...)` per `CLAUDE.md`, so hiding a page here only spares the
 * operator a 401, it does not protect anything.
 */
export function RequireAuth({ children }: { readonly children: ReactNode }) {
  const { user, loading, mustChangePassword } = useAuth();
  const location = useLocation();

  // The session is an HttpOnly cookie, so whether one exists is only known once the API has
  // answered. Redirecting before then would bounce a signed-in operator to the login page on
  // every reload.
  if (loading) return null;
  // Remember the WHOLE address, query string included, so sign-in returns the operator to
  // exactly where they were — a filtered view, a tab, a cold deep link or a reload.
  if (!user) {
    return <Navigate to="/login" replace state={{ from: location.pathname + location.search }} />;
  }
  // A one-time password gets nothing else done: the API refuses everything but this.
  if (mustChangePassword && location.pathname !== '/change-password') {
    return <Navigate to="/change-password" replace />;
  }
  return <>{children}</>;
}
