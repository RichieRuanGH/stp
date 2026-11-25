import { isRiskState, RISK_STATE_OPTIONS, type RiskState } from '../../api/risk';
import { WITHDRAWAL_STATUSES, WITHDRAWAL_STATUS_LABEL, type Bilingual } from '@stp/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { getWithdrawal, listWithdrawals } from '../../api/withdrawals';
import type { Withdrawal, WithdrawalQuery } from '../../api/types';
import { useT } from '../../app/lang-state';
import { DataTable, type Column } from '../../components/DataTable';
import { Drawer } from '../../components/Drawer';
import { ListNotice } from '../../components/ListNotice';
import { PageHead } from '../../components/PageHead';
import { Pager } from '../../components/Pager';
import { usePaging } from '../../lib/use-paging';
import { StatusPill, WithdrawalDetailBody } from './WithdrawalDetail';

const COPY = {
  title: { en: 'Withdrawal transactions', zh: '出金交易' },
  lead: {
    en: 'Withdrawals entered by hand and debited from the customer on RooRooEx. A withdrawal that needs review is held against the customer’s balance until someone checks Integral and closes it here.',
    zh: '手工录入、并从 RooRooEx 上的客户账户扣款的出金。待核实的出金会一直占用客户余额，直到有人到 Integral 核实并在此结案。',
  },
  all: { en: 'All statuses', zh: '全部状态' },
  status: { en: 'Status', zh: '状态' },
  risk: { en: 'Risk review', zh: '风控审核' },
  search: { en: 'Search', zh: '搜索' },
  searchPh: { en: 'Transaction ID or customer', zh: '交易号或客户' },
  empty: { en: 'No withdrawals yet.', zh: '暂无出金。' },
  cols: {
    when: { en: 'Entered', zh: '录入时间' },
    txn: { en: 'Transaction ID', zh: '交易号' },
    customer: { en: 'Customer', zh: '客户' },
    amount: { en: 'Amount', zh: '金额' },
    status: { en: 'Status', zh: '状态' },
    by: { en: 'Entered by', zh: '录入人' },
  },
  detail: { en: 'Withdrawal', zh: '出金' },
  loading: { en: 'Loading…', zh: '加载中…' },
} as const satisfies Record<string, Bilingual | Record<string, Bilingual>>;

function useDebounced<T>(value: T, ms: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return debounced;
}

export function WithdrawalsPage() {
  const t = useT();
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<WithdrawalQuery['status']>('all');
  const [riskState, setRiskState] = useState<RiskState | ''>('');
  const [search, setSearch] = useState('');
  const [openId, setOpenId] = useState<string | null>(null);
  const q = useDebounced(search.trim(), 250);
  const paging = usePaging(JSON.stringify([status, q, riskState]));

  const list = useQuery({
    queryKey: ['withdrawals', status, q, riskState, paging.offset],
    queryFn: () =>
      listWithdrawals({
        status,
        search: q,
        ...(riskState ? { riskState } : {}),
        offset: paging.offset,
      }),
  });
  const detail = useQuery({
    queryKey: ['withdrawal', openId],
    queryFn: () => getWithdrawal(openId as string),
    enabled: openId !== null,
  });

  const columns = useMemo<readonly Column<Withdrawal>[]>(
    () => [
      { id: 'when', header: COPY.cols.when, cell: (w) => new Date(w.createdAt).toLocaleString() },
      { id: 'txn', header: COPY.cols.txn, mono: true, cell: (w) => w.externalTransactionId },
      { id: 'customer', header: COPY.cols.customer, cell: (w) => w.customerName },
      {
        id: 'amount',
        header: COPY.cols.amount,
        align: 'end',
        mono: true,
        cell: (w) => `${w.amount} ${w.currency}`,
      },
      { id: 'status', header: COPY.cols.status, cell: (w) => <StatusPill status={w.status} /> },
      { id: 'by', header: COPY.cols.by, cell: (w) => w.enteredByName },
    ],
    [],
  );

  const rows = list.data?.rows ?? [];

  return (
    <div className="page">
      <PageHead title={COPY.title} lead={COPY.lead} />
      <div className="toolbar">
        <label className="pickf">
          <span>{t(COPY.status)}</span>
          <select
            aria-label={t(COPY.status)}
            value={status}
            onChange={(e) => setStatus(e.target.value as WithdrawalQuery['status'])}
          >
            <option value="all">{t(COPY.all)}</option>
            {WITHDRAWAL_STATUSES.map((s) => (
              <option key={s} value={s}>
                {t(WITHDRAWAL_STATUS_LABEL[s])}
              </option>
            ))}
          </select>
        </label>
        <label className="pickf">
          <span>{t(COPY.risk)}</span>
          <select
            aria-label={t(COPY.risk)}
            value={riskState}
            onChange={(e) => setRiskState(isRiskState(e.target.value) ? e.target.value : '')}
          >
            <option value="">{t(COPY.all)}</option>
            {RISK_STATE_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {t(o.label)}
              </option>
            ))}
          </select>
        </label>
        <label className="pickf grow">
          <span>{t(COPY.search)}</span>
          <input
            type="search"
            aria-label={t(COPY.search)}
            placeholder={t(COPY.searchPh)}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </label>
      </div>

      <ListNotice
        error={list.error}
        notWired={list.isSuccess && !list.data.wired}
        onRetry={() => void list.refetch()}
      />
      <DataTable
        rows={rows}
        columns={columns}
        empty={COPY.empty}
        onRowClick={(w) => setOpenId(w.withdrawalId)}
        isSelected={(w) => w.withdrawalId === openId}
      />
      <Pager
        total={list.data?.total ?? 0}
        shown={rows.length}
        offset={paging.offset}
        onPrev={paging.prev}
        onNext={paging.next}
      />

      <Drawer
        open={openId !== null}
        title={COPY.detail}
        mono
        onClose={() => setOpenId(null)}
        sub={detail.data ? <StatusPill status={detail.data.withdrawal.status} /> : null}
      >
        {detail.data ? (
          <WithdrawalDetailBody
            detail={detail.data}
            onResolved={() => {
              void queryClient.invalidateQueries({ queryKey: ['withdrawal', openId] });
              void queryClient.invalidateQueries({ queryKey: ['withdrawals'] });
            }}
          />
        ) : (
          <p className="hint">{detail.isError ? '' : t(COPY.loading)}</p>
        )}
      </Drawer>
    </div>
  );
}
