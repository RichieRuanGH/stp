import { isRiskState, RISK_STATE_OPTIONS } from '../../api/risk';
import {
  REASON_LABEL,
  STATUS_LABEL,
  WAITING_CONFIRM_REASONS,
  type DepositStatus,
  type WaitingConfirmReason,
} from '@stp/shared';
import { useQuery } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { depositCounts, listDepositChannels, listDeposits } from '../../api/deposits';
import type { Deposit, DepositKind } from '../../api/types';
import { useT } from '../../app/lang-state';
import { DataTable, type Column } from '../../components/DataTable';
import { Drawer } from '../../components/Drawer';
import { ListNotice } from '../../components/ListNotice';
import { PageHead } from '../../components/PageHead';
import { Pager } from '../../components/Pager';
import { usePaging } from '../../lib/use-paging';
import { StagePipeline, type ReasonCounts, type StageCounts } from '../../components/StagePipeline';
import { DepositDetail } from './DepositDetail';

/** Copy ported from the prototype, console-prototype.html:496-511. */
const COPY = {
  title: { en: 'Deposit transactions', zh: '入金交易' },
  lead: {
    en: 'Every deposit pushed by a channel, from receipt to RooRoo crediting. Pick a stage to filter the list.',
    zh: '渠道推送的每一笔入金，从接收到 RooRoo 入账。点击流程节点筛选列表。',
  },
  today: { en: 'Today ▾', zh: '今天 ▾' },
  export: { en: 'Export CSV', zh: '导出 CSV' },
  empty: {
    en: 'No deposits match these filters. Clear the search or pick another stage.',
    zh: '没有符合条件的入金。请清空搜索或选择其他节点。',
  },
  // A failed request is not an empty result, and the advice for one is wrong for the other:
  // there is nothing here to clear, and the rows may well exist.
  emptyFailed: {
    en: 'Nothing to show — the list could not be loaded.',
    zh: '无内容可显示——列表加载失败。',
  },
  searchL: { en: 'Search', zh: '搜索' },
  searchPh: {
    en: 'Transaction no, sender, reference, customer',
    zh: '交易号、付款方、Reference、客户',
  },
  channel: { en: 'Channel', zh: '渠道' },
  risk: { en: 'Risk review', zh: '风控审核' },
  type: { en: 'Type', zh: '类型' },
  all: { en: 'All', zh: '全部' },
  fiat: { en: 'Fiat', zh: '法币' },
  crypto: { en: 'Crypto', zh: '加密' },
  shown: { en: 'shown', zh: '条' },
  notMatched: { en: 'Not matched', zh: '未匹配' },
  ref: { en: 'Ref', zh: 'Ref' },
  pagerNote: { en: 'No deposits yet.', zh: '暂无入金。' },
  rooRooTxn: { en: 'RooRoo txn', zh: 'RooRoo 交易号' },
  cols: {
    received: { en: 'Received', zh: '接收时间' },
    no: { en: 'Transaction no', zh: '交易号' },
    channel: { en: 'Channel', zh: '渠道' },
    asset: { en: 'Asset', zh: '资产' },
    amount: { en: 'Amount', zh: '金额' },
    sender: { en: 'Sender', zh: '付款方' },
    customer: { en: 'Customer', zh: '客户' },
    status: { en: 'Status', zh: '状态' },
    age: { en: 'Age', zh: '时长' },
  },
} as const;

const ZERO_COUNTS: StageCounts = {
  all: 0,
  NEW: 0,
  PROCESSING: 0,
  WAITING_CONFIRM: 0,
  DONE: 0,
  FAILED: 0,
};

const STATUSES: readonly string[] = ['NEW', 'PROCESSING', 'WAITING_CONFIRM', 'DONE', 'FAILED'];
const isStatus = (v: string | null): v is DepositStatus => v !== null && STATUSES.includes(v);
const isReason = (v: string | null): v is WaitingConfirmReason =>
  v !== null && (WAITING_CONFIRM_REASONS as readonly string[]).includes(v);

const STATUS_CLS: Record<DepositStatus, string> = {
  NEW: 's-new',
  PROCESSING: 's-proc',
  WAITING_CONFIRM: 's-wait',
  DONE: 's-done',
  FAILED: 's-fail',
};

/**
 * Deposit transactions. Markup is the prototype's renderDeposits (console-prototype.html:
 * 665-697): .page > .pagehead > section.pipeline > section.board (.filters, table, .pager).
 */
export function DepositsPage() {
  const t = useT();
  const [params, setParams] = useSearchParams();
  const [selected, setSelected] = useState<Deposit | null>(null);

  // Filters live in the URL so a filtered view is linkable. An unparseable value falls back
  // to the default rather than rendering nothing.
  const rawStage = params.get('stage');
  const stage: DepositStatus | 'all' = isStatus(rawStage) ? rawStage : 'all';
  const rawReason = params.get('reason');
  const reason: WaitingConfirmReason | null = isReason(rawReason) ? rawReason : null;
  const search = params.get('q') ?? '';
  const channel = params.get('channel') ?? '';
  const rawKind = params.get('kind');
  const kind: DepositKind | '' = rawKind === 'FIAT' || rawKind === 'CRYPTO' ? rawKind : '';
  const rawRisk = params.get('risk');
  const riskState = isRiskState(rawRisk) ? rawRisk : '';

  const setParam = (updates: Record<string, string>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(updates)) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    setParams(next, { replace: true });
  };

  // A new filter starts again from the first page.
  const paging = usePaging(JSON.stringify([stage, reason, search, channel, kind, riskState]));
  const query = useQuery({
    queryKey: [
      'deposits',
      { stage, reason, search, channel, kind, riskState, offset: paging.offset },
    ],
    queryFn: () =>
      listDeposits({
        status: stage,
        reason,
        search,
        channel,
        kind,
        ...(riskState ? { riskState } : {}),
        offset: paging.offset,
      }),
  });

  /**
   * The stage pipeline's numbers.
   *
   * A second request rather than something derived from `rows`: the list is paginated and
   * filtered, so counting the rows on screen would report the page, not the stage. Until this
   * existed the header showed ZERO_COUNTS, which read 0 while rows were listed underneath.
   */
  const countsQuery = useQuery({ queryKey: ['deposit-counts'], queryFn: depositCounts });
  // From the database, so a new channel is offered the moment it exists.
  const channelsQuery = useQuery({ queryKey: ['deposit-channels'], queryFn: listDepositChannels });
  const counts: StageCounts = countsQuery.data
    ? {
        all:
          countsQuery.data.NEW +
          countsQuery.data.PROCESSING +
          countsQuery.data.WAITING_CONFIRM +
          countsQuery.data.DONE +
          countsQuery.data.FAILED,
        NEW: countsQuery.data.NEW,
        PROCESSING: countsQuery.data.PROCESSING,
        WAITING_CONFIRM: countsQuery.data.WAITING_CONFIRM,
        DONE: countsQuery.data.DONE,
        FAILED: countsQuery.data.FAILED,
      }
    : ZERO_COUNTS;

  /** The Waiting Confirm chips under the pipeline, from the same single request. */
  const reasonCounts: ReasonCounts = (countsQuery.data?.byReason ?? {}) as ReasonCounts;

  const rows = query.data?.rows ?? [];
  /**
   * `isSuccess &&`, not `?? false`. The api boundary reports `wired: true` for deposits, so the
   * only way this page could ever claim otherwise was by reading an absent answer as "not wired"
   * — which is what a request still in flight, and a request that failed, both look like.
   */
  const notWired = query.isSuccess && !query.data.wired;

  const columns = useMemo<readonly Column<Deposit>[]>(
    () => [
      { id: 'received', header: COPY.cols.received, cell: (d) => d.receivedAt, className: 'num' },
      // The operator's number, not our UUID. `txnId` stays the key for selection.
      { id: 'no', header: COPY.cols.no, cell: (d) => d.providerTxnId, mono: true },
      {
        id: 'channel',
        header: COPY.cols.channel,
        cell: (d) => (
          <span className="ch">
            {d.channel}
            <i>{t(d.kind === 'FIAT' ? COPY.fiat : COPY.crypto)}</i>
          </span>
        ),
      },
      { id: 'asset', header: COPY.cols.asset, cell: (d) => d.asset, mono: true },
      {
        // The exact string the API gave. Never reformatted, never rounded.
        id: 'amount',
        header: COPY.cols.amount,
        cell: (d) => d.grossAmount,
        align: 'end',
        className: 'amt',
      },
      {
        id: 'sender',
        header: COPY.cols.sender,
        cell: (d) => (
          <>
            <span className="mono trunc" title={d.senderDisplay}>
              {d.senderDisplay}
            </span>
            {d.reference ? (
              <span className="st-sub">
                {t(COPY.ref)} {d.reference}
              </span>
            ) : d.network ? (
              <span className="st-sub">{d.network}</span>
            ) : null}
          </>
        ),
      },
      {
        id: 'customer',
        header: COPY.cols.customer,
        cell: (d) => d.customerName ?? <span className="nomatch">{t(COPY.notMatched)}</span>,
      },
      {
        id: 'status',
        header: COPY.cols.status,
        cell: (d) => (
          <>
            <span className={`st ${STATUS_CLS[d.status]}`}>{t(STATUS_LABEL[d.status])}</span>
            {d.status === 'DONE' && d.rooRooTransactionId ? (
              <span className="st-sub mono">
                {t(COPY.rooRooTxn)} {d.rooRooTransactionId}
              </span>
            ) : null}
            {d.waitingReason ? (
              <span className="st-sub">{t(REASON_LABEL[d.waitingReason])}</span>
            ) : null}
          </>
        ),
      },
      {
        id: 'age',
        header: COPY.cols.age,
        cell: (d) => `${d.ageMinutes} min`,
        align: 'end',
        className: 'age',
      },
    ],
    [t],
  );

  return (
    <div className="page">
      <PageHead
        title={COPY.title}
        lead={COPY.lead}
        actions={
          <>
            <button type="button" className="btn" disabled>
              {t(COPY.today)}
            </button>
            <button type="button" className="btn" disabled>
              {t(COPY.export)}
            </button>
          </>
        }
      />

      <StagePipeline
        counts={counts}
        reasonCounts={reasonCounts}
        active={stage}
        activeReason={reason}
        onPick={(next) => setParam({ stage: next === 'all' ? '' : next, reason: '' })}
        onPickReason={(r) => setParam({ reason: r ?? '', stage: r ? 'WAITING_CONFIRM' : stage })}
      />

      <ListNotice
        error={query.error}
        notWired={notWired}
        onRetry={() => {
          void query.refetch();
          void countsQuery.refetch();
        }}
      />

      <section className="board" aria-label={t(COPY.title)}>
        <div className="filters">
          <div className="field grow">
            <label htmlFor="q">{t(COPY.searchL)}</label>
            <input
              id="q"
              type="search"
              value={search}
              placeholder={t(COPY.searchPh)}
              onChange={(e) => setParam({ q: e.target.value })}
            />
          </div>
          <div className="field">
            <label htmlFor="fch">{t(COPY.channel)}</label>
            <select
              id="fch"
              value={channel}
              onChange={(e) => setParam({ channel: e.target.value })}
            >
              <option value="">{t(COPY.all)}</option>
              {(channelsQuery.data ?? []).map((c) => (
                <option key={c.channelCode} value={c.channelCode}>
                  {c.channelCode}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="fk">{t(COPY.type)}</label>
            <select id="fk" value={kind} onChange={(e) => setParam({ kind: e.target.value })}>
              <option value="">{t(COPY.all)}</option>
              <option value="FIAT">{t(COPY.fiat)}</option>
              <option value="CRYPTO">{t(COPY.crypto)}</option>
            </select>
          </div>
          <div className="field">
            <label htmlFor="frs">{t(COPY.risk)}</label>
            <select id="frs" value={riskState} onChange={(e) => setParam({ risk: e.target.value })}>
              <option value="">{t(COPY.all)}</option>
              {RISK_STATE_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {t(o.label)}
                </option>
              ))}
            </select>
          </div>
          <span className="meta">
            {rows.length} {t(COPY.shown)}
          </span>
        </div>

        <DataTable
          rows={rows}
          columns={columns}
          empty={query.isError ? COPY.emptyFailed : COPY.empty}
          onRowClick={(d) => setSelected(d)}
          isSelected={(d) => d.txnId === selected?.txnId}
        />

        {/* The "no deposits yet" note only while empty; with rows the pager shows the count. */}
        <Pager
          total={query.data?.total ?? 0}
          shown={rows.length}
          offset={paging.offset}
          note={rows.length === 0 && paging.offset === 0 ? COPY.pagerNote : undefined}
          onPrev={paging.prev}
          onNext={paging.next}
        />
      </section>

      <Drawer
        open={selected !== null}
        // The number the operator knows this deposit by, not our internal id.
        title={selected?.providerTxnId ?? ''}
        mono
        onClose={() => setSelected(null)}
        sub={
          selected ? (
            <>
              <span className="amtbig">
                {selected.grossAmount}
                <small>{selected.asset}</small>
              </span>
              <span className={`st ${STATUS_CLS[selected.status]}`}>
                {t(STATUS_LABEL[selected.status])}
              </span>
            </>
          ) : null
        }
      >
        {selected ? <DepositDetail deposit={selected} /> : null}
      </Drawer>
    </div>
  );
}
