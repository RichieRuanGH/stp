import {
  WITHDRAWAL_STATUS_CLASS,
  WITHDRAWAL_STATUS_LABEL,
  type WithdrawalStatus,
} from '@stp/shared';
import type { WithdrawalDetail as Detail } from '../../api/types';
import { useAuth } from '../../app/auth-state';
import { useT } from '../../app/lang-state';
import { RiskPanel } from '../../components/RiskPanel';
import { ResolveWithdrawalForm } from './ResolveWithdrawalForm';

const COPY = {
  customer: { en: 'Customer', zh: '客户' },
  txnId: { en: 'Transaction ID', zh: '交易号' },
  amount: { en: 'Amount', zh: '金额' },
  status: { en: 'Status', zh: '状态' },
  why: { en: 'Why', zh: '原因' },
  rooTxn: { en: 'RooRooEx transaction ID', zh: 'RooRooEx 交易号' },
  after: { en: 'Balance after', zh: '扣款后余额' },
  entry: { en: 'At entry', zh: '录入时' },
  entryFigures: {
    en: 'RooRooEx available {a}, held {r}, read {when}',
    zh: 'RooRooEx 可用 {a}，已占用 {r}，读取于 {when}',
  },
  enteredBy: { en: 'Entered by', zh: '录入人' },
  note: { en: 'Note', zh: '备注' },
  closedBy: { en: 'Closed by', zh: '结案人' },
  history: { en: 'History', zh: '处理历史' },
  calls: { en: 'Calls to RooRooEx', zh: 'RooRooEx 调用' },
  attempt: { en: 'Attempt', zh: '第几次' },
  result: { en: 'Result', zh: '结果' },
  duration: { en: 'Time', zh: '耗时' },
  noCalls: { en: 'Not sent yet.', zh: '尚未发送。' },
} as const;

const when = (iso: string) => new Date(iso).toLocaleString();

export function StatusPill({ status }: { readonly status: WithdrawalStatus }) {
  const t = useT();
  return (
    <span className={`st ${WITHDRAWAL_STATUS_CLASS[status]}`}>
      {t(WITHDRAWAL_STATUS_LABEL[status])}
    </span>
  );
}

/** The body of the withdrawal panel: the facts, the history, the calls, and (if due) the close form. */
export function WithdrawalDetailBody({
  detail,
  onResolved,
}: {
  readonly detail: Detail;
  readonly onResolved: () => void;
}) {
  const t = useT();
  const { can } = useAuth();
  const w = detail.withdrawal;
  const row = (label: keyof typeof COPY, value: React.ReactNode) => (
    <>
      <dt>{t(COPY[label])}</dt>
      <dd>{value}</dd>
    </>
  );

  return (
    <div>
      <dl className="kv">
        {row('status', <StatusPill status={w.status} />)}
        {w.failureReason ? row('why', w.failureReason) : null}
        {row('customer', w.customerName)}
        {row('txnId', <span className="mono">{w.externalTransactionId}</span>)}
        {row(
          'amount',
          <span className="mono">
            {w.amount} {w.currency}
          </span>,
        )}
        {w.roorooTransactionId
          ? row('rooTxn', <span className="mono">{w.roorooTransactionId}</span>)
          : null}
        {w.balanceAfter
          ? row(
              'after',
              <span className="mono">
                {w.balanceAfter} {w.currency}
              </span>,
            )
          : null}
        {row(
          'entry',
          t(COPY.entryFigures)
            .replace('{a}', `${w.roorooAvailableAtEntry} ${w.currency}`)
            .replace('{r}', `${w.reservedAtEntry} ${w.currency}`)
            .replace('{when}', when(w.checkedAt)),
        )}
        {row('enteredBy', `${w.enteredByName} · ${when(w.createdAt)}`)}
        {w.note ? row('note', w.note) : null}
        {w.resolvedByName && w.resolvedAt
          ? row(
              'closedBy',
              `${w.resolvedByName} · ${when(w.resolvedAt)} · ${w.resolutionNote ?? ''}`,
            )
          : null}
      </dl>

      <RiskPanel kind="withdrawal" id={w.withdrawalId} onActed={() => onResolved()} />

      <h3 className="ptitle">{t(COPY.history)}</h3>
      <ol className="hist">
        {detail.history.map((h, i) => (
          <li key={i}>
            <b>{h.toStatus}</b> · {h.changedByName} · {when(h.changedAt)}
            {h.reason ? <div className="st-sub">{h.reason}</div> : null}
          </li>
        ))}
      </ol>

      <h3 className="ptitle">{t(COPY.calls)}</h3>
      {detail.calls.length === 0 ? (
        <p className="hint">{t(COPY.noCalls)}</p>
      ) : (
        <table className="tbl">
          <thead>
            <tr>
              <th>{t(COPY.attempt)}</th>
              <th>{t(COPY.result)}</th>
              <th>HTTP</th>
              <th>{t(COPY.duration)}</th>
            </tr>
          </thead>
          <tbody>
            {detail.calls.map((c, i) => (
              <tr key={i}>
                <td className="mono">{c.attemptNo}</td>
                <td>
                  {c.result}
                  {c.errorMessage ? <div className="st-sub">{c.errorMessage}</div> : null}
                </td>
                <td className="mono">{c.httpStatus ?? '–'}</td>
                <td className="mono">{c.durationMs} ms</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {w.status === 'NEEDS_REVIEW' && can('WITHDRAWAL_RESOLVE') ? (
        <ResolveWithdrawalForm withdrawal={w} onResolved={() => onResolved()} />
      ) : null}
    </div>
  );
}
