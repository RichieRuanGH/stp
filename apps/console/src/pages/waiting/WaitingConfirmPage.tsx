import {
  REASON_LABEL,
  WAITING_CONFIRM_REASONS,
  type Bilingual,
  type WaitingConfirmReason,
} from '@stp/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { depositCounts, listDepositChannels, listWaitingConfirm } from '../../api/deposits';
import type { Deposit } from '../../api/types';
import { useAuth } from '../../app/auth-state';
import { useT } from '../../app/lang-state';
import { DataTable, type Column } from '../../components/DataTable';
import { Drawer } from '../../components/Drawer';
import { ListNotice } from '../../components/ListNotice';
import { Toast } from '../../components/Toast';
import { ResolvePanel } from './ResolvePanel';
import { PageHead } from '../../components/PageHead';
import { Pager } from '../../components/Pager';
import { usePaging } from '../../lib/use-paging';

/** Copy from the prototype's renderWaiting (console-prototype.html:1291-1311). */
const COPY = {
  title: { en: 'Waiting Confirm', zh: '待确认' },
  lead: {
    // Dual approval is a later sprint (Richie, 2026-10-07); DEPOSIT_ASSIGN_CUSTOMER and
    // MANUAL_CONFIRM are seeded LOG_ONLY, so both actions are final when the operator takes
    // them. Saying so is the warning the removed approval promise used to hide.
    en: 'Deposits that stopped before Done, newest first. Each row says why it stopped and what resolves it. Assigning a customer and confirming by hand are final when you save them, and are recorded in the audit log.',
    zh: '未到 Done 的入金，最新的排在前面。每行说明停止原因和处理方式。指定客户和手工确认保存后即为最终结果，并记入审计日志。',
  },
  export: { en: 'Export CSV', zh: '导出 CSV' },
  all: { en: 'All', zh: '全部' },
  searchL: { en: 'Search', zh: '搜索' },
  searchPh: {
    en: 'Transaction no, sender, reference, customer',
    zh: '交易号、付款方、Reference、客户',
  },
  channel: { en: 'Channel', zh: '渠道' },
  shown: { en: 'shown', zh: '条' },
  empty: {
    en: 'Nothing is waiting here. Clear the filters to see the whole queue.',
    zh: '这里没有待处理的入金。清空筛选可查看全部队列。',
  },
  // A failed request is not an empty queue: there is nothing to clear and the rows may exist.
  emptyFailed: {
    en: 'Nothing to show — the queue could not be loaded.',
    zh: '无内容可显示——队列加载失败。',
  },
  pager: {
    en: 'The age turns amber after 30 minutes and red after 2 hours.',
    zh: '等待超过 30 分钟显示琥珀色，超过 2 小时显示红色。',
  },
  notMatched: { en: 'Not matched', zh: '未匹配' },
  cols: {
    waiting: { en: 'Waiting', zh: '已等待' },
    no: { en: 'Transaction no', zh: '交易号' },
    amount: { en: 'Amount', zh: '金额' },
    sender: { en: 'Sender', zh: '付款方' },
    why: { en: 'Why it stopped', zh: '停止原因' },
    next: { en: 'What resolves it', zh: '处理方式' },
  },
} as const;

/** The prototype's SUB_INFO (console-prototype.html:1269-1277): [why, what resolves it]. */
const REASON_INFO: Record<WaitingConfirmReason, readonly [Bilingual, Bilingual]> = {
  NO_CUSTOMER_MATCH: [
    {
      en: 'No active whitelist entry has this sender, so the system does not know whose deposit it is.',
      zh: '白名单中没有该付款方的启用条目，系统无法确定是谁的入金。',
    },
    {
      en: 'Add the sender to a customer’s whitelist, then retry',
      zh: '把付款方加入客户的白名单，然后重试',
    },
  ],
  MULTIPLE_CUSTOMERS: [
    {
      en: 'The sender details point to active whitelist entries of different customers. The system will not guess.',
      zh: '付款方信息命中了不同客户的启用白名单条目，系统不会自行选择。',
    },
    { en: 'Choose which customer sent it, then retry', zh: '选择实际付款的客户，然后重试' },
  ],
  CUSTOMER_SUSPENDED: [
    {
      en: 'Exactly one customer matched, but that customer is suspended or closed, so the deposit was not credited.',
      zh: '只匹配到一个客户，但该客户已暂停或关闭，因此未入账。',
    },
    {
      en: 'Check the customer’s status and RooRooEx account, then retry',
      zh: '确认客户状态和 RooRooEx 账户后重试',
    },
  ],
  ROOROO_DEPOSIT_FAILED: [
    {
      en: 'The customer is known, but RooRooEx did not credit it. The panel shows what it answered.',
      zh: '客户已确定，但 RooRooEx 没有入账。面板中显示了它的答复。',
    },
    {
      en: 'Correct what the answer points at and retry; if it may have been credited, check Integral first',
      zh: '按答复修正后重试；如果可能已入账，先到 Integral 核对',
    },
  ],
  RISK_REJECTED: [
    {
      en: 'The external risk review refused this deposit, so it was not credited. The risk panel shows the reason.',
      zh: '外部风控审核拒绝了这笔入金，因此未入账。风控面板中显示了原因。',
    },
    {
      en: 'Request a re-review if the policy allows it, or mark the deposit failed',
      zh: '如果策略允许，申请复审；否则标记入金失败',
    },
  ],
  RISK_TIMEOUT: [
    {
      en: 'The external risk review did not answer in time, so the deposit was not credited.',
      zh: '外部风控审核没有在规定时间内答复，因此未入账。',
    },
    {
      en: 'Request a re-review, release it locally with a second person, or mark it failed',
      zh: '申请复审、由两个人在本地放行，或标记失败',
    },
  ],
  OTHER: [
    {
      en: 'Something outside the usual cases stopped this deposit. The note says what.',
      zh: '其他原因导致该入金停止，详见说明。',
    },
    { en: 'Read the note, then pick an action', zh: '查看说明后选择处理方式' },
  ],
};

/** The prototype's reason-tag colour classes, `.reason.r-*` (console-prototype.html:276-277). */
const REASON_CLASS: Record<WaitingConfirmReason, string> = {
  NO_CUSTOMER_MATCH: 'r-nm',
  MULTIPLE_CUSTOMERS: 'r-mul',
  CUSTOMER_SUSPENDED: 'r-sus',
  ROOROO_DEPOSIT_FAILED: 'r-rdf',
  RISK_REJECTED: 'r-rdf',
  RISK_TIMEOUT: 'r-rdf',
  OTHER: 'r-oth',
};

/** The prototype's age colouring: amber after 30 minutes, red after 2 hours. */
const ageClass = (min: number) => (min > 120 ? 'agev hot' : min > 30 ? 'agev warm' : 'agev');

/**
 * Waiting Confirm. Markup is the prototype's renderWaiting (console-prototype.html:1291-1311):
 * .page > .pagehead > section.board (reason tabs, .filters, one table, .pager).
 */
export function WaitingConfirmPage() {
  const t = useT();
  const { can } = useAuth();
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<WaitingConfirmReason | 'all'>('all');
  const [search, setSearch] = useState('');
  const [channel, setChannel] = useState('');
  /** The deposit whose actions are open. One at a time: each action is about one deposit. */
  const [selected, setSelected] = useState<Deposit | null>(null);
  /** What to say after an action that closed the panel and removed the row. */
  const [toast, setToast] = useState<Bilingual | null>(null);

  /**
   * The reason tab, the search and the channel all go to the API, like every other list: the
   * queue is paged, so filtering one page here would give wrong counts and hide matching rows.
   */
  const paging = usePaging(JSON.stringify([tab, search, channel]));
  const query = useQuery({
    queryKey: ['waiting-confirm', { tab, search, channel, offset: paging.offset }],
    queryFn: () =>
      listWaitingConfirm({
        ...(tab === 'all' ? {} : { reason: tab }),
        search,
        channel,
        offset: paging.offset,
      }),
  });
  /** The tab numbers: the whole queue by reason, not the page on screen. */
  const countsQuery = useQuery({ queryKey: ['deposit-counts'], queryFn: depositCounts });
  // From the database, so a new channel is offered the moment it exists.
  const channelsQuery = useQuery({ queryKey: ['deposit-channels'], queryFn: listDepositChannels });
  const rows = query.data?.rows ?? [];
  // `isSuccess &&`, not `?? false`: an absent answer is a request in flight or one that failed,
  // and neither is the endpoint telling us it is a stub. See components/ListNotice.
  const notWired = query.isSuccess && !query.data.wired;

  // In the order the API gives: newest first. Not re-sorted here, so the page and the API agree.
  const count = (r: WaitingConfirmReason | 'all') =>
    r === 'all' ? (countsQuery.data?.WAITING_CONFIRM ?? 0) : (countsQuery.data?.byReason?.[r] ?? 0);

  const columns: readonly Column<Deposit>[] = [
    {
      id: 'waiting',
      header: COPY.cols.waiting,
      cell: (d) => (
        <>
          <span className={ageClass(d.ageMinutes)}>{d.ageMinutes} min</span>
          <span className="st-sub num">{d.receivedAt}</span>
        </>
      ),
    },
    {
      id: 'no',
      header: COPY.cols.no,
      cell: (d) => (
        <>
          <span className="mono">{d.providerTxnId}</span>
          <span className="st-sub">{d.channel}</span>
        </>
      ),
    },
    {
      id: 'amount',
      header: COPY.cols.amount,
      align: 'end',
      cell: (d) => (
        <>
          <span className="amt">{d.grossAmount}</span>
          <span className="st-sub mono">{d.asset}</span>
        </>
      ),
    },
    {
      id: 'sender',
      header: COPY.cols.sender,
      cell: (d) => (
        <>
          <span className="mono trunc" title={d.senderDisplay}>
            {d.senderDisplay}
          </span>
          {d.customerName ? (
            <span className="st-sub">{d.customerName}</span>
          ) : (
            <span className="st-sub nomatch">{t(COPY.notMatched)}</span>
          )}
        </>
      ),
    },
    {
      id: 'why',
      header: COPY.cols.why,
      cell: (d) =>
        d.waitingReason ? (
          <span className={`reason ${REASON_CLASS[d.waitingReason]}`}>
            {t(REASON_LABEL[d.waitingReason])}
          </span>
        ) : null,
    },
    {
      id: 'next',
      header: COPY.cols.next,
      className: 'next',
      cell: (d) => (d.waitingReason ? t(REASON_INFO[d.waitingReason][1]) : null),
    },
  ];

  const tabs: readonly (WaitingConfirmReason | 'all')[] = ['all', ...WAITING_CONFIRM_REASONS];

  return (
    <div className="page">
      <PageHead
        title={COPY.title}
        lead={COPY.lead}
        actions={
          <button type="button" className="btn" disabled>
            {t(COPY.export)}
          </button>
        }
      />

      <ListNotice
        error={query.error}
        notWired={notWired}
        onRetry={() => {
          void query.refetch();
        }}
      />

      <section className="board" aria-label={t(COPY.title)}>
        <div className="tabs" role="tablist">
          {tabs.map((k) => (
            <button
              key={k}
              type="button"
              role="tab"
              className={`tab${tab === k ? ' on' : ''}`}
              aria-selected={tab === k}
              onClick={() => setTab(k)}
            >
              {t(k === 'all' ? COPY.all : REASON_LABEL[k])}
              <b>{count(k)}</b>
            </button>
          ))}
        </div>

        {/* With no queue yet, a selected reason shows what it means and what resolves it,
            using the prototype's SUB_INFO copy that would otherwise only appear per row. */}
        {tab !== 'all' ? (
          <div style={{ padding: '12px 12px 0' }}>
            <div className="callout plain">
              <span>
                <b>{t(REASON_LABEL[tab])}.</b> {t(REASON_INFO[tab][0])}
              </span>
              <span className="note">{t(REASON_INFO[tab][1])}</span>
            </div>
          </div>
        ) : null}

        <div className="filters">
          <div className="field grow">
            <label htmlFor="wcq">{t(COPY.searchL)}</label>
            <input
              id="wcq"
              type="search"
              value={search}
              placeholder={t(COPY.searchPh)}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="wcch">{t(COPY.channel)}</label>
            <select id="wcch" value={channel} onChange={(e) => setChannel(e.target.value)}>
              <option value="">{t(COPY.all)}</option>
              {(channelsQuery.data ?? []).map((c) => (
                <option key={c.channelCode} value={c.channelCode}>
                  {c.channelCode}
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
        />

        <Pager
          total={query.data?.total ?? 0}
          shown={rows.length}
          offset={paging.offset}
          note={rows.length === 0 && paging.offset === 0 ? COPY.pager : undefined}
          onPrev={paging.prev}
          onNext={paging.next}
        />
      </section>

      <Drawer
        open={selected !== null}
        title={selected?.providerTxnId ?? ''}
        mono
        sub={
          selected?.waitingReason ? (
            <>
              <span className={`reason ${REASON_CLASS[selected.waitingReason]}`}>
                {t(REASON_LABEL[selected.waitingReason])}
              </span>
              <span className="st-sub">{t(REASON_INFO[selected.waitingReason][0])}</span>
            </>
          ) : null
        }
        onClose={() => setSelected(null)}
      >
        {selected ? (
          <ResolvePanel
            // Keyed by the deposit, so opening another row does not show the previous one's
            // result — which would read as an answer about the deposit on screen.
            key={selected.txnId}
            deposit={selected}
            canResolve={can('DEPOSIT_RESOLVE')}
            onResolved={(message) => {
              setSelected(null);
              setToast(message);
            }}
            onChanged={() => {
              void queryClient.invalidateQueries({ queryKey: ['waiting-confirm'] });
              void queryClient.invalidateQueries({ queryKey: ['deposit-counts'] });
            }}
          />
        ) : null}
      </Drawer>

      <Toast message={toast} onDismiss={() => setToast(null)} />
    </div>
  );
}
