import {
  REASON_LABEL,
  STATUS_CLASS,
  STATUS_LABEL,
  WAITING_CONFIRM_REASONS,
  type Bilingual,
  type DepositStatus,
  type WaitingConfirmReason,
} from '@stp/shared';
import { useT } from '../app/lang-state';

export type StageCounts = Readonly<Record<DepositStatus | 'all', number>>;
export type ReasonCounts = Readonly<Partial<Record<WaitingConfirmReason, number>>>;

/** Prototype copy, console-prototype.html:499-502. */
const COPY = {
  run: { en: 'Matching runs every 5 minutes.', zh: '匹配每 5 分钟运行一次。' },
  counts: { en: 'Counts for today', zh: '今日统计' },
  newSub: { en: 'Waiting for next run', zh: '等待下次运行' },
  procSub: { en: 'Matching and crediting', zh: '匹配与入账中' },
  reasons: { en: 'Waiting Confirm reasons', zh: '待确认原因' },
  showAll: { en: 'Show all stages', zh: '显示全部' },
  label: { en: 'Deposit pipeline', zh: '入金流程' },
} as const;

/**
 * The pipeline strip — "the signature element" (console-prototype.html:99). Markup is the
 * prototype's renderDeposits (:672-683): NEW -> PROCESSING -> SVG branch -> the three
 * outcomes, then a row of Waiting Confirm reason chips.
 *
 * Behaviour matches the prototype too: clicking the selected stage again clears it, a reason
 * chip selects Waiting Confirm plus that reason, and "Show all stages" only appears while a
 * filter is active.
 */
export function StagePipeline({
  counts,
  reasonCounts = {},
  active,
  activeReason = null,
  onPick,
  onPickReason,
}: {
  readonly counts: StageCounts;
  readonly reasonCounts?: ReasonCounts | undefined;
  readonly active: DepositStatus | 'all';
  readonly activeReason?: WaitingConfirmReason | null | undefined;
  readonly onPick: (stage: DepositStatus | 'all') => void;
  readonly onPickReason?: ((reason: WaitingConfirmReason | null) => void) | undefined;
}) {
  const t = useT();

  const stage = (status: DepositStatus, sub?: Bilingual) => (
    <button
      key={status}
      type="button"
      className={`stage ${STATUS_CLASS[status]}${active === status ? ' sel' : ''}`}
      aria-pressed={active === status}
      onClick={() => onPick(active === status ? 'all' : status)}
    >
      <span className="lbl">
        <i />
        {t(STATUS_LABEL[status])}
      </span>
      <span className="val">{counts[status]}</span>
      {sub ? <span className="sub">{t(sub)}</span> : null}
    </button>
  );

  const filtered = active !== 'all' || activeReason !== null;

  return (
    <section className="pipeline" aria-label={t(COPY.label)}>
      <div className="pl-head">
        <span className="live">
          <span className="dot" />
          {t(COPY.run)}
        </span>
        <span>{t(COPY.counts)}</span>
      </div>

      <div className="flow">
        {stage('NEW', COPY.newSub)}
        <div className="link" />
        {stage('PROCESSING', COPY.procSub)}
        <svg className="branch" viewBox="0 0 64 120" preserveAspectRatio="none" aria-hidden="true">
          <path d="M0 60 C 32 60, 32 18, 64 18" />
          <path d="M0 60 L64 60" />
          <path d="M0 60 C 32 60, 32 102, 64 102" />
        </svg>
        <div className="outcomes" data-testid="outcomes">
          {stage('DONE')}
          {stage('WAITING_CONFIRM')}
          {stage('FAILED')}
        </div>
      </div>

      <div className="waitsubs">
        <span className="t">{t(COPY.reasons)}</span>
        {WAITING_CONFIRM_REASONS.map((r) => (
          <button
            key={r}
            type="button"
            className={`chip${activeReason === r ? ' sel' : ''}`}
            aria-pressed={activeReason === r}
            onClick={() => onPickReason?.(activeReason === r ? null : r)}
          >
            {t(REASON_LABEL[r])}
            <b>{reasonCounts[r] ?? 0}</b>
          </button>
        ))}
        {filtered ? (
          <button
            type="button"
            className="chip"
            onClick={() => {
              onPick('all');
              onPickReason?.(null);
            }}
          >
            {t(COPY.showAll)}
          </button>
        ) : null}
      </div>
    </section>
  );
}
