import type { Bilingual } from '@stp/shared';
import { isApiError } from '../api/errors';
import { useT } from '../app/lang-state';

/**
 * The one line above a list that says why it is empty.
 *
 * There are three different reasons a list shows nothing, and they ask the operator to do three
 * different things: the endpoint is not built yet (wait for us), the request failed (tell us, or
 * sign in again), or there genuinely are no matching rows (change the filter). Each page used to
 * decide this from `query.data?.wired ?? false`, which is false while loading AND false on
 * failure — so every page claimed the API was not connected whenever anything went wrong, and
 * flashed the same claim on every normal load. An operator whose session had idled out was sent
 * looking for a broken server.
 *
 * Reasons are ranked, because more than one can be true at once and only the most actionable is
 * worth saying: a failure is reported over an unwired endpoint, and "no rows" is the table's own
 * empty row rather than anything here.
 */
const COPY = {
  failed: { en: 'This list could not be loaded.', zh: '列表加载失败。' },
  unreachable: {
    en: 'Cannot reach the server. Is the API running?',
    zh: '无法连接服务器。API 是否正在运行？',
  },
  retry: { en: 'Try again', zh: '重试' },
  notWired: {
    en: 'The API is not connected yet, so this list is empty by design.',
    zh: 'API 尚未接入，因此列表为空（预期行为）。',
  },
  requestId: { en: 'Request', zh: '请求编号' },
} as const satisfies Record<string, Bilingual>;

export type ListNoticeProps = {
  /** The query's error, or null. Anything truthy is reported as a failure. */
  readonly error: unknown;
  /**
   * True only when the api boundary ANSWERED and said this endpoint is a stub. Pass
   * `query.isSuccess && !query.data.wired` — never `query.data?.wired ?? false`, which is the
   * expression this component exists to replace.
   */
  readonly notWired: boolean;
  /** Refetch, when there is something worth retrying. */
  readonly onRetry?: () => void;
};

export function ListNotice({ error, notWired, onRetry }: ListNoticeProps) {
  const t = useT();

  if (error) {
    // API_UNREACHABLE is the browser's own failed fetch, not a refusal from the API. "The server
    // is not running" and "the server said no" send a developer to different places.
    const unreachable = isApiError(error, 'API_UNREACHABLE');
    const detail = error instanceof Error ? error.message : null;
    const requestId = isApiError(error) ? error.requestId : null;

    return (
      <div className="callout" role="alert">
        <span>
          <b>{t(unreachable ? COPY.unreachable : COPY.failed)}</b>
          {!unreachable && detail ? ` ${detail}` : null}
          {requestId ? (
            <span className="st-sub mono">
              {t(COPY.requestId)} {requestId}
            </span>
          ) : null}
        </span>
        {onRetry ? (
          <span className="acts">
            <button type="button" className="btn" onClick={onRetry}>
              {t(COPY.retry)}
            </button>
          </span>
        ) : null}
      </div>
    );
  }

  if (notWired) {
    return (
      <div className="callout" role="status">
        <span>{t(COPY.notWired)}</span>
      </div>
    );
  }

  return null;
}
