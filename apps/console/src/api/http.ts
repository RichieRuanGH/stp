import { ApiError } from './errors';

/**
 * The single typed fetch the whole console goes through.
 *
 * Everything the API contract requires on every call lives here, so no page can forget one:
 *
 *  - `credentials: 'include'` — the session is an HttpOnly cookie. Without this the browser
 *    sends nothing and every request is a 401.
 *  - `X-Requested-With` on state-changing calls — the API's CSRF second lock. A cross-site
 *    form cannot set a header, which is the whole point.
 *  - the error shape — `{ code, message, requestId }` becomes an `ApiError`, so pages branch
 *    on a stable code and never on a message.
 */
/**
 * Where the API is. 3100 rather than the guide's 3000, because the old Express system holds
 * 3000 in Docker and the two run side by side during the migration.
 */
const BASE = (import.meta.env['VITE_API_URL'] as string | undefined) ?? 'http://localhost:3100';

/**
 * Listeners told when a request answers 401 — that is, when the session has gone.
 *
 * The session ends on a clock, not on a click: `iam.security_policy` closes an idle one after
 * 15 minutes. So the console is signed out while the operator is still looking at it, and every
 * request from then on answers 401. Without somewhere central to notice, each page shows its own
 * version of "no data" and none of them says the true reason.
 *
 * A listener set rather than a direct import of the auth state: `api/` is the data boundary and
 * knows nothing about React. `AuthProvider` subscribes, and the returned function unsubscribes.
 */
type UnauthorizedListener = () => void;
const unauthorizedListeners = new Set<UnauthorizedListener>();

export function onUnauthorized(listener: UnauthorizedListener): () => void {
  unauthorizedListeners.add(listener);
  return () => unauthorizedListeners.delete(listener);
}

/**
 * The session endpoints are exempt.
 *
 * `GET /auth/me` answers 401 on every cold load — that is the question "is there a session"
 * getting its normal answer, not a session ending. `POST /auth/login` answers 401 for a wrong
 * password, which the login form reports itself. Firing here for either would mean the login
 * page fighting its own form for control of the screen.
 */
const SESSION_PATHS = ['/api/v1/auth/me', '/api/v1/auth/login'];

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const method = init.method ?? 'GET';
  const headers = new Headers(init.headers);
  if (!['GET', 'HEAD'].includes(method)) {
    headers.set('x-requested-with', 'XMLHttpRequest');
    if (init.body) headers.set('content-type', 'application/json');
  }

  let response: Response;
  try {
    response = await fetch(`${BASE}${path}`, { ...init, headers, credentials: 'include' });
  } catch {
    // A failed fetch is the API being down or unreachable, which reads very differently to an
    // operator than a refusal from the API itself.
    throw new ApiError(0, 'API_UNREACHABLE', 'Cannot reach the server. Is the API running?', null);
  }

  if (response.ok) {
    return response.status === 204 ? (undefined as T) : ((await response.json()) as T);
  }

  throw await refusal(response, path);
}

/**
 * The `ApiError` for an answer that was not a success, after announcing a session that has gone.
 * Shared by every call that reads a body, JSON or not.
 */
async function refusal(response: Response, path: string): Promise<ApiError> {
  const body = (await response.json().catch(() => null)) as {
    code?: string;
    message?: string;
    requestId?: string;
    details?: Record<string, unknown>;
  } | null;

  // Announced, then still thrown: the caller gets its rejection either way, so a page that
  // handles its own errors keeps working and no promise is left unsettled.
  if (response.status === 401 && !SESSION_PATHS.some((p) => path.startsWith(p))) {
    for (const listener of unauthorizedListeners) listener();
  }

  return new ApiError(
    response.status,
    body?.code ?? 'UNEXPECTED_ERROR',
    body?.message ?? `The server returned ${response.status}.`,
    body?.requestId ?? null,
    body?.details ?? null,
  );
}

/** A GET whose answer is a file (the CSV export). Errors are the same `ApiError`s as any call. */
async function callBlob(path: string): Promise<Blob> {
  let response: Response;
  try {
    response = await fetch(`${BASE}${path}`, { credentials: 'include' });
  } catch {
    throw new ApiError(0, 'API_UNREACHABLE', 'Cannot reach the server. Is the API running?', null);
  }
  if (response.ok) return response.blob();
  throw await refusal(response, path);
}

export const api = {
  get: <T>(path: string) => call<T>(path),
  /** A file, as a `Blob`: for downloads. */
  blob: (path: string) => callBlob(path),
  post: <T>(
    path: string,
    body?: unknown,
    options?: { idempotencyKey?: string; headers?: Record<string, string> },
  ) =>
    call<T>(path, {
      method: 'POST',
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      // Lets the API tell a double-click apart from a second deliberate attempt, and answer
      // the first with the deposit already created instead of a conflict.
      ...(options?.idempotencyKey || options?.headers
        ? {
            headers: {
              ...options.headers,
              ...(options.idempotencyKey ? { 'idempotency-key': options.idempotencyKey } : {}),
            },
          }
        : {}),
    }),
  /**
   * PATCH, not PUT: every editable record in this system refuses a body that changes nothing
   * and records each field sent as a field that was touched. A PUT of the whole form would
   * fill the customer book's history with rows claiming the name changed when only the note
   * did. Callers send the changed fields and nothing else.
   */
  patch: <T>(path: string, body: unknown) =>
    call<T>(path, { method: 'PATCH', body: JSON.stringify(body) }),
  /**
   * PUT, for the one record that is a settings page rather than a list of things: the whole form
   * is the record, and its two secrets are each optional (left out = keep the stored one).
   */
  put: <T>(path: string, body: unknown) =>
    call<T>(path, { method: 'PUT', body: JSON.stringify(body) }),
  /** `keepalive` lets the request outlive the page, for releasing something as the tab closes. */
  delete: <T>(path: string, options?: { keepalive?: boolean }) =>
    call<T>(path, { method: 'DELETE', ...(options?.keepalive ? { keepalive: true } : {}) }),
};

/** Turns a filter object into a query string, dropping anything empty. */
export function qs(params: Record<string, string | number | undefined | null>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === '') continue;
    search.set(key, String(value));
  }
  const text = search.toString();
  return text ? `?${text}` : '';
}
