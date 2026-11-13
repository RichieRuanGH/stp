import type { FetchLike } from './auth';
import { DEFAULT_TIMEOUT_MS, type ZaiConfig } from './config';
import { ZaiApiError, ZaiNetworkError } from './errors';

/**
 * Zai's health check: `GET /status` on the AUTH service, the same host as the token endpoint
 * (`https://<that host>/status`), answering `{ "status": "healthy" }`. It needs no token. (Found on
 * 2026-11-13: on the core and platform API hosts `/status` is a 401 and `/tools/status`, the path
 * the Postman collection shows, is a 404, so neither is a health check there.)
 *
 * Proves Zai's authentication service is reachable and well; it says nothing about whether a
 * credential is accepted — that is `checkCredentials`.
 *
 * Resolves when the answer is a 2xx whose `status` is `healthy`. Rejects with `ZaiNetworkError`
 * (no answer) or `ZaiApiError` (a non-2xx, or a 2xx that does not say healthy).
 */
export async function fetchStatus(
  config: Pick<ZaiConfig, 'authUrl' | 'timeoutMs'>,
  fetchImpl: FetchLike,
): Promise<void> {
  const url = `${new URL(config.authUrl).origin}/status`;
  let res: Response;
  try {
    res = await fetchImpl(url, {
      method: 'GET',
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(config.timeoutMs ?? DEFAULT_TIMEOUT_MS),
    });
  } catch (e) {
    throw new ZaiNetworkError('GET', '/status', e instanceof Error && e.name === 'TimeoutError');
  }
  const body: unknown = await res.json().catch(() => null);
  const state =
    body && typeof body === 'object' ? (body as Record<string, unknown>)['status'] : undefined;
  if (!res.ok) throw new ZaiApiError(res.status, 'GET', '/status', body ?? 'no detail');
  if (state !== 'healthy') {
    throw new ZaiApiError(
      res.status,
      'GET',
      '/status',
      `status is ${typeof state === 'string' ? JSON.stringify(state) : 'missing'}, not "healthy"`,
    );
  }
}

/**
 * `fetchStatus` for a caller that has only the token address (a stored credential whose secrets
 * cannot be opened can still be checked for reachability). Uses the global `fetch` unless one is given.
 */
export function checkZaiStatus(
  authUrl: string,
  options: { readonly fetch?: FetchLike; readonly timeoutMs?: number } = {},
): Promise<void> {
  const fetchImpl: FetchLike = options.fetch ?? ((url, init) => fetch(url, init));
  return fetchStatus(
    { authUrl, ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}) },
    fetchImpl,
  );
}
