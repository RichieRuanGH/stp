import { vi } from 'vitest';

/**
 * A stand-in for the API, installed on `globalThis.fetch`.
 *
 * The API is a genuine external boundary — another process over HTTP — so stubbing it in a
 * component test is not the same thing as stubbing one of our own services. What these tests
 * assert is always what the console DID with the answer, never that the stub was called.
 *
 * The default is an API that answers "no session, no rows": a signed-out console with nothing
 * in it. A test that needs a session or rows says so.
 */
export type FakeRoute = { readonly status?: number; readonly body?: unknown };

const SIGNED_OUT: Record<string, FakeRoute> = {
  'GET /api/v1/auth/me': {
    status: 401,
    body: { code: 'NOT_SIGNED_IN', message: 'Please sign in.' },
  },
};

const EMPTY_LIST = { rows: [], total: 0 };

export function installFakeApi(routes: Record<string, FakeRoute> = {}): void {
  const table: Record<string, FakeRoute> = { ...SIGNED_OUT, ...routes };

  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost');
    const key = `${init?.method ?? 'GET'} ${url.pathname}`;
    // Anything unmatched is an empty, successful answer: a page under test should not fail
    // because some other call it happens to make has no stub.
    const fallback: FakeRoute = {
      status: 200,
      body: url.pathname.endsWith('/customers/counts')
        ? // The real answer always names every status; a page that adds them up needs all four.
          { ACTIVE: 0, SUSPENDED: 0, CLOSED: 0, DELETED: 0 }
        : url.pathname.endsWith('/deposits/channels')
          ? []
          : url.pathname.endsWith('/counts')
            ? {}
            : EMPTY_LIST,
    };
    const route = table[key] ?? fallback;

    const status = route.status ?? 200;
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => route.body ?? EMPTY_LIST,
    } as Response;
  }) as unknown as typeof fetch;
}

/** A session the console accepts, for tests that need to be past the login page. */
export function signedInAs(
  username = 'lena',
  permissions: readonly string[] = ['DEPOSIT_VIEW', 'DEPOSIT_RESOLVE', 'DEPOSIT_MANUAL_ENTRY'],
  roles: readonly string[] = ['OPERATOR'],
): Record<string, FakeRoute> {
  const session = {
    user: { userId: 'u-1', username, displayName: username },
    permissions,
    roles,
    mustChangePassword: false,
  };
  return {
    'GET /api/v1/auth/me': { status: 200, body: session },
    'POST /api/v1/auth/login': { status: 201, body: session },
    'POST /api/v1/auth/logout': { status: 201, body: { ok: true } },
  };
}
