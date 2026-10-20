import type { Bilingual } from '@stp/shared';
import { useState } from 'react';
import { useT } from '../app/lang-state';

const COPY = {
  heading: { en: 'Status', zh: '状态' },
  confirm: { en: 'Confirm', zh: '确认' },
  cancel: { en: 'Cancel', zh: '取消' },
  failed: { en: 'Could not change the status:', zh: '状态修改失败：' },
  reason: { en: 'Why (for the person who approves)', zh: '原因（给审批人看）' },
} as const satisfies Record<string, Bilingual>;

export type StatusAction = {
  /** The status this action sets. */
  readonly to: string;
  readonly label: Bilingual;
  /** What the operator is told before it happens; they confirm it with a second click. */
  readonly confirm: Bilingual;
  readonly danger?: boolean;
  /** Ask for a reason before it is sent: the change will wait for a second person. */
  readonly reasonRequired?: boolean;
};

/**
 * The buttons that change a record's status, with a confirmation step.
 *
 * A status is not a form field: closing a customer or disabling an account changes what the
 * system will do with money, so it is its own action, named for what it does, and asks once more
 * before it is sent. The page owns the request; this only asks, and shows what came back.
 */
export function StatusActions({
  actions,
  pending,
  error,
  onRun,
}: {
  readonly actions: readonly StatusAction[];
  readonly pending: boolean;
  /** The API's own message when the change was refused. */
  readonly error: string | null;
  readonly onRun: (to: string, reason?: string) => void;
}) {
  const t = useT();
  const [asking, setAsking] = useState<StatusAction | null>(null);
  const [reason, setReason] = useState('');

  return (
    <div
      className="sec"
      style={{ marginTop: 28, paddingTop: 16, borderTop: '1px solid var(--line)' }}
    >
      {/* A line and room above: a different kind of action from the form's Save. */}
      <h4>{t(COPY.heading)}</h4>
      {asking ? (
        <div className="callout" role="alertdialog" aria-label={t(asking.label)}>
          <span>{t(asking.confirm)}</span>
          {asking.reasonRequired ? (
            <span style={{ display: 'block', marginTop: 8 }}>
              <label htmlFor="status-reason">
                <b>{t(COPY.reason)}</b>
              </label>
              <input
                id="status-reason"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                style={{ width: '100%', marginTop: 4 }}
              />
            </span>
          ) : null}
          <span className="btnrow" style={{ marginTop: 8 }}>
            <button
              type="button"
              className={`btn${asking.danger ? ' dangerb' : ' primary'}`}
              disabled={pending || (asking.reasonRequired === true && !reason.trim())}
              onClick={() => onRun(asking.to, asking.reasonRequired ? reason.trim() : undefined)}
            >
              {t(COPY.confirm)}: {t(asking.label)}
            </button>
            <button
              type="button"
              className="btn"
              disabled={pending}
              onClick={() => setAsking(null)}
            >
              {t(COPY.cancel)}
            </button>
          </span>
        </div>
      ) : (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {actions.map((a) => (
            <button
              key={a.to}
              type="button"
              className={`btn${a.danger ? ' warnb' : ''}`}
              disabled={pending}
              onClick={() => setAsking(a)}
            >
              {t(a.label)}
            </button>
          ))}
        </div>
      )}
      {error ? (
        <div className="callout" role="alert" style={{ marginTop: 8 }}>
          <span>
            <b>{t(COPY.failed)}</b> {error}
          </span>
        </div>
      ) : null}
    </div>
  );
}
