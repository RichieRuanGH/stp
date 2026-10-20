import type { Bilingual } from '@stp/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { isApiError } from '../../api/errors';
import {
  approveRequest,
  cancelRequest,
  listApprovals,
  rejectRequest,
  type Approval,
  type ApprovalStatus,
  type ApproveResult,
} from '../../api/iam';
import { useT } from '../../app/lang-state';
import { ConfirmButton } from '../../components/ConfirmButton';
import { IssuedPassword } from '../../components/IssuedPassword';
import { DataTable, type Column } from '../../components/DataTable';
import { Drawer } from '../../components/Drawer';
import { ListNotice } from '../../components/ListNotice';
import { PageHead } from '../../components/PageHead';
import { Pager } from '../../components/Pager';
import { ReasonAction } from '../../components/ReasonAction';
import { usePaging } from '../../lib/use-paging';

const COPY = {
  title: { en: 'Approval queue', zh: '审批队列' },
  lead: {
    en: 'Changes that need a second person. Whoever asks cannot approve their own request; another person with the approve permission decides. Approving makes the change, in the same step.',
    zh: '需要第二个人审批的变更。提出者不能批准自己的请求，必须由另一位有审批权限的人决定。批准的同时完成变更。',
  },
  statusL: { en: 'Status', zh: '状态' },
  mine: { en: 'Only my requests', zh: '只看我提出的' },
  all: { en: 'All', zh: '全部' },
  status: {
    PENDING: { en: 'Waiting', zh: '待审批' },
    APPROVED: { en: 'Approved', zh: '已批准' },
    REJECTED: { en: 'Rejected', zh: '已拒绝' },
    CANCELLED: { en: 'Withdrawn', zh: '已撤回' },
    EXPIRED: { en: 'Expired', zh: '已过期' },
  },
  empty: { en: 'No requests.', zh: '没有请求。' },
  cols: {
    type: { en: 'Request', zh: '请求' },
    by: { en: 'Asked by', zh: '提出人' },
    when: { en: 'Asked', zh: '提出时间' },
    why: { en: 'Reason', zh: '原因' },
    status: { en: 'Status', zh: '状态' },
  },
  about: { en: 'About', zh: '对象' },
  proposed: { en: 'What is proposed', zh: '拟变更内容' },
  before: { en: 'Before', zh: '变更前' },
  decision: { en: 'Decision', zh: '处理结果' },
  decidedBy: { en: 'by', zh: '处理人' },
  approve: { en: 'Approve', zh: '批准' },
  approveNote: { en: 'Approve and make the change', zh: '批准并执行变更' },
  approveHint: {
    en: 'The change is made at once, in the same step. A note is optional.',
    zh: '变更会立即在同一步中执行。备注可选。',
  },
  reject: { en: 'Reject', zh: '拒绝' },
  rejectHint: { en: 'Nothing changes. A comment is required.', zh: '不做任何变更。必须填写意见。' },
  cancel: { en: 'Withdraw this request', zh: '撤回这条请求' },
  cancelQ: {
    en: 'Withdraw your request? Nothing will change.',
    zh: '撤回你的请求？不会有任何变更。',
  },
  ownRequest: {
    en: 'This is your own request. Someone else has to decide it.',
    zh: '这是你自己提出的请求，需要由其他人决定。',
  },
  cannotDecide: {
    en: 'You do not hold the permission to decide this kind of request.',
    zh: '你没有决定这类请求的权限。',
  },
  issued: { en: 'One-time password for', zh: '一次性密码，用户：' },
  issuedNote: {
    en: 'Shown once and not stored anywhere. Give it to them privately. They must change it at first sign-in.',
    zh: '仅显示这一次，系统不保存明文。请私下交给对方，对方首次登录必须修改。',
  },
  copy: { en: 'Copy', zh: '复制' },
  copied: { en: 'Copied', zh: '已复制' },
  dismiss: { en: 'I have noted it', zh: '我已记下' },
  approved: { en: 'Approved and done.', zh: '已批准并完成。' },
  rejected: { en: 'Rejected.', zh: '已拒绝。' },
  cancelled: { en: 'Withdrawn.', zh: '已撤回。' },
  failedTo: { en: 'Could not do that:', zh: '操作失败：' },
} as const satisfies Record<string, Bilingual | Record<string, Bilingual>>;

const TONE: Record<ApprovalStatus, string> = {
  PENDING: 's-wait',
  APPROVED: 's-done',
  REJECTED: 's-fail',
  CANCELLED: 's-new',
  EXPIRED: 's-new',
};

/** A value in a request, as a person reads it. */
function show(v: unknown): string {
  if (v === null || v === undefined) return '–';
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

/**
 * One level of nesting laid out flat, so a manual entry reads as a list of fields. The entry's own
 * fields keep their plain names (`amount`, not `payload.amount`): the long prefixed names did not
 * fit the label column and ran into the values.
 */
function flatten(data: Readonly<Record<string, unknown>>): [string, unknown][] {
  return Object.entries(data).flatMap(([k, v]): [string, unknown][] =>
    typeof v === 'object' && v !== null && !Array.isArray(v)
      ? Object.entries(v as Record<string, unknown>).map(([k2, v2]): [string, unknown] => [
          k === 'payload' ? k2 : `${k}.${k2}`,
          v2,
        ])
      : [[k, v]],
  );
}

function Fields({ data }: { readonly data: Readonly<Record<string, unknown>> }) {
  const entries = flatten(data);
  if (entries.length === 0) return <p className="note">–</p>;
  return (
    <dl className="kv">
      {entries.map(([k, v]) => (
        <span key={k} style={{ display: 'contents' }}>
          <dt className="mono">{k}</dt>
          <dd className="mono">{show(v)}</dd>
        </span>
      ))}
    </dl>
  );
}

export function ApprovalsPage() {
  const t = useT();
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<'' | ApprovalStatus>('PENDING');
  const [mine, setMine] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [flash, setFlash] = useState<Bilingual | null>(null);
  const [issued, setIssued] = useState<{ username: string; password: string } | null>(null);

  const paging = usePaging(JSON.stringify([status, mine]));
  const list = useQuery({
    queryKey: ['approvals', { status, mine, offset: paging.offset }],
    queryFn: () => listApprovals({ status, mine, offset: paging.offset }),
  });
  const rows = list.data?.rows ?? [];
  const selected = rows.find((r) => r.requestId === selectedId) ?? null;

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['approvals'] });
    void queryClient.invalidateQueries({ queryKey: ['approval-counts'] });
    // What a request changes shows elsewhere too.
    void queryClient.invalidateQueries({ queryKey: ['users'] });
    void queryClient.invalidateQueries({ queryKey: ['customers'] });
    void queryClient.invalidateQueries({ queryKey: ['whitelist'] });
  };

  const approve = useMutation({
    mutationFn: ({ id, note }: { id: string; note: string }) =>
      approveRequest(id, note || undefined),
    onSuccess: (r: ApproveResult) => {
      setFlash(COPY.approved);
      if (r.temporaryPassword) {
        setIssued({ username: r.username ?? '', password: r.temporaryPassword });
      }
      setSelectedId(null);
      refresh();
    },
  });
  const reject = useMutation({
    mutationFn: ({ id, note }: { id: string; note: string }) => rejectRequest(id, note),
    onSuccess: () => {
      setFlash(COPY.rejected);
      setSelectedId(null);
      refresh();
    },
  });
  const cancel = useMutation({
    mutationFn: (id: string) => cancelRequest(id),
    onSuccess: () => {
      setFlash(COPY.cancelled);
      setSelectedId(null);
      refresh();
    },
  });
  const error = approve.error ?? reject.error ?? cancel.error;

  const columns: readonly Column<Approval>[] = [
    {
      id: 'type',
      header: COPY.cols.type,
      cell: (a) => (
        <>
          <span className="cname">{a.typeName}</span>
          {a.target ? <span className="st-sub">{a.target}</span> : null}
        </>
      ),
    },
    { id: 'by', header: COPY.cols.by, cell: (a) => a.requestedBy },
    {
      id: 'when',
      header: COPY.cols.when,
      cell: (a) => new Date(a.requestedAt).toLocaleString(),
      className: 'num',
    },
    {
      id: 'why',
      header: COPY.cols.why,
      cell: (a) => (
        <span className="trunc" title={a.reason} style={{ maxWidth: 280, display: 'inline-block' }}>
          {a.reason}
        </span>
      ),
    },
    {
      id: 'status',
      header: COPY.cols.status,
      cell: (a) => <span className={`st ${TONE[a.status]}`}>{t(COPY.status[a.status])}</span>,
    },
  ];

  return (
    <div className="page">
      <PageHead title={COPY.title} lead={COPY.lead} />

      {issued ? (
        <IssuedPassword
          username={issued.username}
          password={issued.password}
          onDismiss={() => setIssued(null)}
        />
      ) : null}
      {flash ? (
        <div className="callout" role="status">
          <span>{t(flash)}</span>
        </div>
      ) : null}

      <ListNotice
        error={list.error}
        notWired={false}
        onRetry={() => {
          void list.refetch();
        }}
      />

      <section className="board" aria-label={t(COPY.title)}>
        <div className="filters">
          <div className="field">
            <label htmlFor="aq-status">{t(COPY.statusL)}</label>
            <select
              id="aq-status"
              value={status}
              onChange={(e) => setStatus(e.target.value as typeof status)}
            >
              <option value="">{t(COPY.all)}</option>
              {(Object.keys(COPY.status) as ApprovalStatus[]).map((s) => (
                <option key={s} value={s}>
                  {t(COPY.status[s])}
                </option>
              ))}
            </select>
          </div>
          <label style={{ display: 'flex', gap: 8, alignItems: 'center', alignSelf: 'end' }}>
            <input
              type="checkbox"
              checked={mine}
              onChange={(e) => setMine(e.target.checked)}
              style={{ width: 'auto' }}
            />
            {t(COPY.mine)}
          </label>
        </div>
        <DataTable
          rows={rows}
          columns={columns}
          empty={COPY.empty}
          onRowClick={(a) => {
            setFlash(null);
            setSelectedId(a.requestId);
          }}
          isSelected={(a) => a.requestId === selectedId}
        />
        <Pager
          total={list.data?.total ?? 0}
          shown={rows.length}
          offset={paging.offset}
          note={rows.length === 0 && paging.offset === 0 ? COPY.empty : undefined}
          onPrev={paging.prev}
          onNext={paging.next}
        />
      </section>

      <Drawer
        open={selected !== null}
        title={selected?.typeName ?? ''}
        onClose={() => setSelectedId(null)}
        sub={
          selected ? (
            <span className={`st ${TONE[selected.status]}`}>{t(COPY.status[selected.status])}</span>
          ) : undefined
        }
      >
        {selected ? (
          <div className="form">
            {error ? (
              <div className="callout" role="alert">
                <span>
                  <b>{t(COPY.failedTo)}</b> {error instanceof Error ? error.message : String(error)}
                  {isApiError(error) && error.requestId ? (
                    <span className="st-sub mono">{error.requestId}</span>
                  ) : null}
                </span>
              </div>
            ) : null}

            <dl className="kv">
              <dt>{t(COPY.about)}</dt>
              <dd>{selected.target ?? '–'}</dd>
              <dt>{t(COPY.cols.by)}</dt>
              <dd>
                {selected.requestedBy} · {new Date(selected.requestedAt).toLocaleString()}
              </dd>
              <dt>{t(COPY.cols.why)}</dt>
              <dd>{selected.reason}</dd>
            </dl>

            {selected.before ? (
              <div className="sec">
                <h4>{t(COPY.before)}</h4>
                <Fields data={selected.before} />
              </div>
            ) : null}
            <div className="sec">
              <h4>{t(COPY.proposed)}</h4>
              <Fields data={selected.proposed} />
            </div>

            {selected.status !== 'PENDING' ? (
              <div className="sec">
                <h4>{t(COPY.decision)}</h4>
                <p>
                  {t(COPY.status[selected.status])}
                  {selected.decidedBy ? ` · ${t(COPY.decidedBy)} ${selected.decidedBy}` : ''}
                  {selected.decidedAt ? ` · ${new Date(selected.decidedAt).toLocaleString()}` : ''}
                </p>
                {selected.decisionNote ? <p className="note">{selected.decisionNote}</p> : null}
              </div>
            ) : null}

            {selected.status === 'PENDING' && selected.canDecide ? (
              <>
                <ReasonAction
                  label={COPY.approveNote}
                  hint={COPY.approveHint}
                  tone="primary"
                  required={false}
                  pending={approve.isPending}
                  onSubmit={(note) => approve.mutateAsync({ id: selected.requestId, note })}
                />
                <ReasonAction
                  label={COPY.reject}
                  hint={COPY.rejectHint}
                  tone="danger"
                  pending={reject.isPending}
                  onSubmit={(note) => reject.mutateAsync({ id: selected.requestId, note })}
                />
              </>
            ) : null}
            {selected.status === 'PENDING' && selected.canCancel ? (
              <>
                <p className="note">{t(COPY.ownRequest)}</p>
                <ConfirmButton
                  label={COPY.cancel}
                  question={COPY.cancelQ}
                  tone="warn"
                  pending={cancel.isPending}
                  onConfirm={() => cancel.mutate(selected.requestId)}
                />
              </>
            ) : null}
            {selected.status === 'PENDING' && !selected.canDecide && !selected.canCancel ? (
              <p className="note">{t(COPY.cannotDecide)}</p>
            ) : null}
          </div>
        ) : null}
      </Drawer>
    </div>
  );
}
