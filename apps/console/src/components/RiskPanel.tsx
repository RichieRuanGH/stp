import type { Bilingual } from '@stp/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { isApiError } from '../api/errors';
import {
  cancelWithdrawal,
  getRiskSubject,
  requestOverride,
  requestReReview,
  type RiskCompletion,
  type RiskKind,
  type RiskReview,
} from '../api/risk';
import { useAuth } from '../app/auth-state';
import { useT } from '../app/lang-state';
import { ReasonAction } from './ReasonAction';
import { RequestSentNotice } from './RequestSentNotice';

const COPY = {
  head: { en: 'Risk review', zh: '风控审核' },
  loading: { en: 'Loading the risk review…', zh: '正在读取风控审核…' },
  none: { en: 'No risk review yet.', zh: '尚无风控审核。' },
  request: { en: 'Request', zh: '请求编号' },
  decidedBy: { en: 'Decided by', zh: '决定方' },
  vendorRef: { en: 'Risk party reference', zh: '风控方编号' },
  reason: { en: 'Reason', zh: '原因' },
  expires: { en: 'Answer due', zh: '应答截止' },
  replaces: { en: 'Re-review of', zh: '复审自' },
  completion: { en: 'Completion report', zh: '完成回执' },
  rooTxn: { en: 'RooRooEx transaction ID', zh: 'RooRooEx 交易号' },
  noRooTxn: { en: 'none (closed by hand)', zh: '无（人工结案）' },
  source: { en: 'Confirmed through', zh: '确认方式' },
  reReview: { en: 'Request re-review', zh: '申请复审' },
  reReviewHint: {
    en: 'Sends this same item to the risk party again.',
    zh: '把这笔相同的单据再次交给风控方审核。',
  },
  override: { en: 'Request local release', zh: '申请本地放行' },
  overrideHint: {
    en: 'The risk party did not answer. Another person must approve this before anything is released.',
    zh: '风控方没有答复。需要另一位同事批准后才会放行。',
  },
  cancel: { en: 'Cancel withdrawal', zh: '取消出金' },
  cancelHint: {
    en: 'Ends this withdrawal without sending it and releases the held amount.',
    zh: '不发送，直接结束这笔出金并释放占用金额。',
  },
  failed: { en: 'Could not do that:', zh: '操作失败：' },
  loadFailed: {
    en: 'The risk review could not be loaded, so what it decided is not shown. Try again before acting on this item.',
    zh: '风控审核加载失败，看不到它的结论。处理这笔单据之前请先重试。',
  },
  reReviewSent: {
    en: 'Sent to the risk party again.',
    zh: '已再次交给风控方。',
  },
  cancelled: { en: 'The withdrawal was cancelled.', zh: '出金已取消。' },
} as const satisfies Record<string, Bilingual>;

const STATUS: Record<RiskReview['status'], { label: Bilingual; cls: string }> = {
  SENT: { label: { en: 'Waiting for the risk party', zh: '等待风控方' }, cls: 's-proc' },
  APPROVED: { label: { en: 'Approved', zh: '已批准' }, cls: 's-done' },
  REJECTED: { label: { en: 'Rejected', zh: '已拒绝' }, cls: 's-fail' },
  TIMEOUT: { label: { en: 'Timed out', zh: '已超时' }, cls: 's-wait' },
  SUPERSEDED: { label: { en: 'Replaced by a newer review', zh: '已被新审核取代' }, cls: 's-new' },
};

const SOURCE: Record<NonNullable<RiskReview['decisionSource']>, Bilingual> = {
  VENDOR: { en: 'The risk party', zh: '风控方' },
  LOCAL_APPROVAL: { en: 'Local approval by two people', zh: '两人本地审批' },
};

const ACK: Record<RiskCompletion['ackState'], Bilingual> = {
  PENDING: { en: 'Not confirmed by the risk party yet', zh: '风控方尚未确认' },
  CONFIRMED: { en: 'Confirmed by the risk party', zh: '风控方已确认' },
  DISCREPANCY: { en: 'The risk party reports a discrepancy', zh: '风控方报告不一致' },
};

const when = (iso: string) => new Date(iso).toLocaleString();

/** What was done, so the screen can say so: the item has usually left the list it was opened from. */
export type RiskActed = 'RE_REVIEWED' | 'CANCELLED' | 'OVERRIDE_REQUESTED';

/**
 * The risk review of one deposit or withdrawal: where it stands, who decided, the report of its
 * completion and what the risk party said about it, and the things a person can do about it.
 *
 * A button appears only when the API says the item allows it AND the person holds the permission,
 * so nobody is offered an action that would be refused. The API checks both again when it is done.
 * Shows nothing at all to someone without `RISK_VIEW`, and nothing for an item with no review.
 */
export function RiskPanel({
  kind,
  id,
  onActed,
}: {
  readonly kind: RiskKind;
  readonly id: string;
  readonly onActed?: ((what: RiskActed) => void) | undefined;
}) {
  const t = useT();
  const { can } = useAuth();
  const queryClient = useQueryClient();
  const [overrideAsked, setOverrideAsked] = useState(false);
  // The failure of the action tried last: a new attempt clears the old message, so a failed cancel
  // never shows the text of an earlier failed re-review.
  const [actionError, setActionError] = useState<unknown>(null);

  const q = useQuery({
    queryKey: ['risk', kind, id],
    queryFn: () => getRiskSubject(kind, id),
    enabled: can('RISK_VIEW'),
    refetchOnWindowFocus: 'always',
  });

  const done = (what: RiskActed) => {
    void queryClient.invalidateQueries({ queryKey: ['risk', kind, id] });
    onActed?.(what);
  };
  const reReview = useMutation({
    mutationFn: (note: string) => requestReReview(kind, id, note),
    onMutate: () => setActionError(null),
    onError: setActionError,
    onSuccess: () => done('RE_REVIEWED'),
  });
  const override = useMutation({
    mutationFn: (reason: string) => requestOverride(kind, id, reason),
    onMutate: () => setActionError(null),
    onError: setActionError,
    onSuccess: () => {
      setOverrideAsked(true);
      done('OVERRIDE_REQUESTED');
    },
  });
  const cancel = useMutation({
    mutationFn: (reason: string) => cancelWithdrawal(id, reason),
    onMutate: () => setActionError(null),
    onError: setActionError,
    onSuccess: () => done('CANCELLED'),
  });

  if (!can('RISK_VIEW')) return null;
  if (q.isPending) return <p className="note">{t(COPY.loading)}</p>;
  if (q.isError || !q.data) {
    return (
      <div className="callout warn" role="alert">
        <span>{t(COPY.loadFailed)}</span>
      </div>
    );
  }
  const { reviews, completion, actions } = q.data;
  if (reviews.length === 0 && !completion) return <p className="note">{t(COPY.none)}</p>;

  const error = actionError;
  const showReReview = actions.reReview && can('RISK_MANAGE');
  const showOverride = actions.requestOverride && can('RISK_OVERRIDE_REQUEST');
  const showCancel = kind === 'withdrawal' && actions.cancelWithdrawal && can('WITHDRAWAL_RESOLVE');

  return (
    <div className="sec">
      <h4>{t(COPY.head)}</h4>
      {error ? (
        <div className="callout warn" role="alert">
          <span>
            <b>{t(COPY.failed)}</b>{' '}
            {isApiError(error) || error instanceof Error ? error.message : null}
          </span>
        </div>
      ) : null}
      {overrideAsked ? <RequestSentNotice /> : null}

      <ol className="hist">
        {reviews.map((r) => (
          <li key={r.reviewId}>
            <span className={`st ${STATUS[r.status].cls}`}>{t(STATUS[r.status].label)}</span>
            <div className="st-sub">
              {t(COPY.request)}: <span className="mono">{r.requestNo}</span>
              {r.decisionSource && r.decidedAt
                ? ` · ${t(COPY.decidedBy)}: ${t(SOURCE[r.decisionSource])} · ${when(r.decidedAt)}`
                : ` · ${t(COPY.expires)}: ${when(r.expiresAt)}`}
              {r.vendorRef ? ` · ${t(COPY.vendorRef)}: ${r.vendorRef}` : ''}
              {r.reason ? ` · ${t(COPY.reason)}: ${r.reason}` : ''}
            </div>
          </li>
        ))}
      </ol>

      {completion ? (
        <dl className="kv">
          <dt>{t(COPY.completion)}</dt>
          <dd>
            <span
              className={`st ${completion.ackState === 'CONFIRMED' ? 's-done' : completion.ackState === 'DISCREPANCY' ? 's-fail' : 's-wait'}`}
            >
              {t(ACK[completion.ackState])}
            </span>
            {completion.overdue ? (
              <span className="st-sub"> {t({ en: 'overdue', zh: '已超期' })}</span>
            ) : null}
            {completion.ackNote ? <div className="st-sub">{completion.ackNote}</div> : null}
          </dd>
          <dt>{t(COPY.rooTxn)}</dt>
          <dd className="mono">{completion.rooRooTransactionId ?? t(COPY.noRooTxn)}</dd>
          <dt>{t(COPY.source)}</dt>
          <dd>{completion.confirmSource}</dd>
        </dl>
      ) : null}

      {showReReview ? (
        <ReasonAction
          label={COPY.reReview}
          hint={COPY.reReviewHint}
          pending={reReview.isPending}
          onSubmit={(note) => reReview.mutateAsync(note)}
        />
      ) : null}
      {showOverride ? (
        <ReasonAction
          label={COPY.override}
          hint={COPY.overrideHint}
          tone="warn"
          pending={override.isPending}
          onSubmit={(reason) => override.mutateAsync(reason)}
        />
      ) : null}
      {showCancel ? (
        <ReasonAction
          label={COPY.cancel}
          hint={COPY.cancelHint}
          tone="danger"
          pending={cancel.isPending}
          onSubmit={(reason) => cancel.mutateAsync(reason)}
        />
      ) : null}
    </div>
  );
}

export { COPY as RISK_PANEL_COPY };
