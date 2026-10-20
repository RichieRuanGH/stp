import type { RoleKey } from '@stp/shared';
import { useAuth } from './auth-state';

/**
 * The signed-in user's role, read from the session — never chosen on the page.
 *
 * It decides WHICH NAV ENTRIES ARE SHOWN, nothing more. It is not a security control: real
 * authorisation is server-side, per `docs/design/specs/auth-permissions-audit.md`, where every
 * endpoint carries a session guard and a `@RequirePermission(...)`. (An earlier version let the
 * person switch between operator and admin to review the design from each seat; that switch is
 * gone, so what the menu shows is what the account is.)
 *
 * A user can hold several roles; the highest is used. With none, the least: viewer.
 */
const BY_RANK: readonly [string, RoleKey][] = [
  ['ADMIN', 'admin'],
  ['OPERATOR', 'operator'],
  ['VIEWER', 'viewer'],
];

export function roleOf(roles: readonly string[]): RoleKey {
  for (const [code, key] of BY_RANK) if (roles.includes(code)) return key;
  return 'viewer';
}

export function useRole(): { readonly role: RoleKey } {
  return { role: roleOf(useAuth().roles) };
}
