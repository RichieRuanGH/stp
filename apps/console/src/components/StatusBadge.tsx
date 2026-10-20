import { STATUS_CLASS, STATUS_LABEL, type Bilingual, type DepositStatus } from '@stp/shared';
import { useT } from '../app/lang-state';

/** Uses the global `.st` / `.s-*` classes from global.css (prototype lines 154-164). */
export function StatusBadge({
  status,
  sub,
}: {
  readonly status: DepositStatus;
  readonly sub?: Bilingual | undefined;
}) {
  const t = useT();
  return (
    <span>
      <span className={`st ${STATUS_CLASS[status]}`}>{t(STATUS_LABEL[status])}</span>
      {sub ? <span className="st-sub">{t(sub)}</span> : null}
    </span>
  );
}
