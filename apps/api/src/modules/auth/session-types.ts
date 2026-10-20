import type { ActiveSession } from './auth.service';

/** Where the validated session is attached to the request. */
export const SESSION = 'stpSession';

export type ActiveSessionOrNull = ActiveSession | null;

/** The validated session on a request, or null on a public route. */
export function sessionOf(req: unknown): ActiveSessionOrNull {
  const value = (req as Record<string, unknown> | null)?.[SESSION];
  return (value as ActiveSession | undefined) ?? null;
}
