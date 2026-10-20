import { REASON_LABEL, STATUS_LABEL, type Bilingual } from '@stp/shared';
import { useQuery } from '@tanstack/react-query';
import { getDepositHistory, type HistoryEntry } from '../../api/resolve';
import { useT } from '../../app/lang-state';

const COPY = {
  loading: { en: 'Loading…', zh: '加载中…' },
  failed: { en: 'The history could not be loaded.', zh: '处理历史加载失败。' },
  entered: { en: 'Deposit received', zh: '收到入金' },
  edited: { en: 'Edited', zh: '已修改' },
  rooroo: { en: 'RooRoo credit, attempt', zh: 'RooRoo 入账，第' },
  attemptSuffix: { en: '', zh: '次' },
  checked: { en: 'Checked on Integral', zh: '在 Integral 核对' },
  requested: { en: 'Approval requested', zh: '提交审批' },
  APPROVED: { en: 'Approved', zh: '审批通过' },
  REJECTED: { en: 'Rejected', zh: '审批被拒' },
  CANCELLED: { en: 'Request withdrawn', zh: '申请已撤回' },
  SUCCESS: { en: 'credited', zh: '已入账' },
  FATAL: { en: 'not credited', zh: '未入账' },
  RETRYABLE: { en: 'no usable answer', zh: '无可用答复' },
} as const satisfies Record<string, Bilingual>;

/** A dot colour per kind of line, using the prototype's status tokens. */
function tone(e: HistoryEntry): string {
  if (e.kind === 'ROOROO') return e.callResult === 'SUCCESS' ? 'var(--done)' : 'var(--wait)';
  if (e.kind === 'APPROVAL') {
    return e.to === 'APPROVED'
      ? 'var(--done)'
      : e.to === 'REQUESTED'
        ? 'var(--wait)'
        : 'var(--fail)';
  }
  if (e.to === 'DONE') return 'var(--done)';
  if (e.to === 'FAILED') return 'var(--fail)';
  if (e.to === 'WAITING_CONFIRM') return 'var(--wait)';
  return 'var(--line)';
}

function Line({ entry }: { readonly entry: HistoryEntry }) {
  const t = useT();
  let title: string;
  if (entry.kind === 'APPROVAL') {
    const what = entry.to === 'REQUESTED' ? COPY.requested : COPY[entry.to as keyof typeof COPY];
    title = `${typeof what === 'object' && 'en' in what ? t(what) : (entry.to ?? '')}${
      entry.reason ? ` · ${entry.reason}` : ''
    }`;
  } else if (entry.kind === 'ROOROO') {
    const result = COPY[entry.callResult as 'SUCCESS' | 'FATAL' | 'RETRYABLE'];
    title =
      entry.note === 'Checked on Integral by an operator'
        ? t(COPY.checked)
        : `${t(COPY.rooroo)} ${entry.attempt ?? ''}${t(COPY.attemptSuffix)} — ${result ? t(result) : (entry.callResult ?? '')}`;
  } else if (entry.from === null) {
    title = t(COPY.entered);
  } else if (entry.from === entry.to) {
    title = t(COPY.edited);
  } else {
    const label = (s: string | null) =>
      s && s in STATUS_LABEL ? t(STATUS_LABEL[s as keyof typeof STATUS_LABEL]) : (s ?? '');
    const reason =
      entry.reason && entry.reason in REASON_LABEL
        ? ` (${t(REASON_LABEL[entry.reason as keyof typeof REASON_LABEL])})`
        : '';
    title = `${label(entry.from)} → ${label(entry.to)}${reason}`;
  }
  // A RooRoo call's own note is what it answered; a status change's is what the person said.
  const note =
    entry.kind === 'ROOROO' && entry.note === 'Checked on Integral by an operator'
      ? null
      : entry.note;
  return (
    <li style={{ ['--c' as string]: tone(entry) }}>
      <span>
        {title}
        {note ? <span className="st-sub">{note}</span> : null}
        <span className="by">{entry.actor}</span>
      </span>
      <time dateTime={entry.at}>{new Date(entry.at).toLocaleString()}</time>
    </li>
  );
}

/**
 * Everything that happened to one deposit, oldest first: each change of status and each call to
 * RooRooEx. Deliberately plain — a line, who did it, when — and never what was sent or answered,
 * which can carry account details and lives in the call log.
 */
export function DepositHistory({ txnId }: { readonly txnId: string }) {
  const t = useT();
  const history = useQuery({
    queryKey: ['deposit-history', txnId],
    queryFn: () => getDepositHistory(txnId),
  });
  if (history.isPending) return <p className="note">{t(COPY.loading)}</p>;
  if (history.isError) return <p className="note">{t(COPY.failed)}</p>;
  return (
    <ul className="tl">
      {history.data.map((e, i) => (
        <Line key={`${e.at}-${i}`} entry={e} />
      ))}
    </ul>
  );
}
