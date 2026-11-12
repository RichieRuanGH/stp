import type { Bilingual } from '@stp/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import {
  createCustomer,
  customerCounts,
  customerDiff,
  getLedgerDefaults,
  listCustomers,
  refreshCustomerBalances,
  syncCustomersFromRooRoo,
  updateCustomer,
} from '../../api/customers';
import { isApiError } from '../../api/errors';
import { historyEventsPath } from '../../api/history-events';
import type { Customer } from '../../api/types';
import { isRequested } from '../../api/iam';
import { useAuth } from '../../app/auth-state';
import { useApprovalRequired } from '../../app/use-approval-required';
import { useT } from '../../app/lang-state';
import { DataTable, type Column } from '../../components/DataTable';
import { ListNotice } from '../../components/ListNotice';
import { Drawer } from '../../components/Drawer';
import { PageHead } from '../../components/PageHead';
import { Pager } from '../../components/Pager';
import { RequestSentNotice } from '../../components/RequestSentNotice';
import { StatusActions, type StatusAction } from '../../components/StatusActions';
import { usePaging } from '../../lib/use-paging';
import { currencyKind } from '../../lib/currency-kind';
import { CustomerForm, type CustomerFormValues } from './CustomerForm';

/** Copy from the prototype's renderCustomers (console-prototype.html:895-917). */
const COPY = {
  title: { en: 'Customers', zh: '客户' },
  /**
   * The prototype's lead ended "...take effect after a second operator approves them". Dual
   * approval is a later sprint (Richie, 2026-10-07) and `iam.approval_policy` seeds these
   * actions LOG_ONLY, so that half of the sentence is replaced with what the system does do.
   */
  lead: {
    en: 'Customers that deposits can be credited to. Each is one legal entity on RooRooEx, found by provider (us), customer organisation and legal entity; every credit and debit goes to that account. New customers and changes take effect immediately and are recorded in the audit log.',
    zh: '可入账的客户。每个客户是 RooRooEx 上的一个法人实体，由 Provider（我方）、客户组织和法人实体三项确定；所有上分、下分都指向该账户。新建和修改立即生效，并记入审计日志。',
  },
  export: { en: 'Export CSV', zh: '导出 CSV' },
  sync: { en: 'Sync RooRoo customers', zh: '同步 RooRoo 客户' },
  syncing: { en: 'Syncing…', zh: '同步中…' },
  synced: { en: 'Customers synced from RooRooEx:', zh: '已从 RooRooEx 同步客户：' },
  syncCreated: { en: 'new', zh: '新建' },
  syncExisting: { en: 'already here', zh: '已存在' },
  syncRequested: { en: 'waiting for approval', zh: '待审批' },
  syncSkipped: { en: 'Not created:', zh: '未能创建：' },
  syncFailed: { en: 'Could not sync customers:', zh: '同步客户失败：' },
  refresh: { en: 'Refresh balances', zh: '刷新余额' },
  refreshing: { en: 'Refreshing…', zh: '刷新中…' },
  refreshed: {
    en: 'Balances refreshed from RooRooEx:',
    zh: '已从 RooRooEx 刷新余额：',
  },
  refreshCounts: { en: 'accounts', zh: '个账户' },
  refreshFailedFor: { en: 'Could not be read for', zh: '以下客户组织读取失败：' },
  refreshFailed: { en: 'Could not refresh balances:', zh: '刷新余额失败：' },
  fiat: { en: 'Fiat', zh: '法币' },
  crypto: { en: 'Crypto', zh: '加密货币' },
  balCols: {
    currency: { en: 'Currency', zh: '币种' },
    kind: { en: 'Type', zh: '类型' },
    balance: { en: 'Balance', zh: '余额' },
    available: { en: 'Available', zh: '可用' },
    asOf: { en: 'As of', zh: '更新时间' },
  },
  noBalance: { en: 'Not read yet', zh: '尚未读取' },
  viewHistory: { en: 'View history events', zh: '查看历史事件' },
  newCustomer: { en: 'New customer', zh: '新建客户' },
  editTitle: { en: 'Edit customer', zh: '修改客户' },
  all: { en: 'All', zh: '全部' },
  searchL: { en: 'Search', zh: '搜索' },
  searchPh: {
    en: 'Customer name, organisation or legal entity',
    zh: '客户名称、客户组织或法人实体',
  },
  shown: { en: 'shown', zh: '条' },
  empty: { en: 'No customers yet.', zh: '暂无客户。' },
  noAccount: { en: 'No RooRooEx account yet', zh: '尚无 RooRooEx 账户' },
  // A failed request is not an empty book: the customers may well be there.
  emptyFailed: {
    en: 'Nothing to show — the list could not be loaded.',
    zh: '无内容可显示——列表加载失败。',
  },
  pager: { en: 'No customers yet.', zh: '暂无客户。' },
  cols: {
    customer: { en: 'Customer', zh: '客户' },
    cptyOrg: { en: 'Customer organisation', zh: '客户组织' },
    cptyAccount: { en: 'Legal entity (account)', zh: '法人实体（账户）' },
    status: { en: 'Status', zh: '状态' },
    balance: { en: 'RooRooEx balance', zh: 'RooRooEx 余额' },
    whitelist: { en: 'Whitelist', zh: '白名单' },
    deposits: { en: 'Deposits, 30 days', zh: '近 30 天入金' },
    lastDeposit: { en: 'Last deposit', zh: '最近入金' },
    lastChanged: { en: 'Last changed', zh: '最近修改' },
  },
} as const;

/** The prototype's CUST_ST (console-prototype.html:785-790). */
const CUST_ST: Record<Customer['status'], readonly [Bilingual, string]> = {
  ACTIVE: [{ en: 'Active', zh: '启用' }, 's-done'],
  SUSPENDED: [{ en: 'Suspended', zh: '暂停' }, 's-wait'],
  CLOSED: [{ en: 'Closed', zh: '已关闭' }, 's-new'],
  DELETED: [{ en: 'Deleted', zh: '已删除' }, 's-new'],
};

/**
 * No 'pend': dual approval is a later sprint, and `customer.dict_customer_status` holds only
 * ACTIVE, SUSPENDED and CLOSED. The prototype's "Awaiting approval" tab would filter for a
 * state the database cannot represent, and always read zero.
 */
type Tab = 'all' | Customer['status'];
/**
 * What the operator is told when a save is refused.
 *
 * The API's own message is shown, not a generic one: the refusals an operator can act on are
 * specific — "another customer already uses this RooRoo user id" tells them to go look for that
 * customer, and `CONFLICT` tells them nothing.
 */
const SAVE_FAILED = { en: 'Could not save:', zh: '保存失败：' } as const;

/**
 * What can be done to a customer from where it is. A closed customer can only be reopened; an
 * active one can be suspended (held at the match step, reversible) or closed (over).
 */
function statusActions(
  status: Customer['status'],
  reopenNeedsApproval: boolean,
): readonly StatusAction[] {
  const suspend: StatusAction = {
    to: 'SUSPENDED',
    label: { en: 'Suspend customer', zh: '暂停客户' },
    confirm: {
      en: 'Deposits from this customer will wait in Waiting Confirm until it is reactivated.',
      zh: '该客户的入金将停在待确认，直到重新启用。',
    },
    danger: true,
  };
  const close: StatusAction = {
    to: 'CLOSED',
    label: { en: 'Close customer', zh: '关闭客户' },
    confirm: {
      en: 'A closed customer cannot be credited. This is refused while any of its deposits is not Done or Failed.',
      zh: '关闭后该客户不能再入账。只要它还有未完成（非 Done / Failed）的入金，就无法关闭。',
    },
    danger: true,
  };
  const reopen = (label: Bilingual): StatusAction => ({
    to: 'ACTIVE',
    label,
    confirm: { en: 'The customer can be credited again.', zh: '该客户可以重新入账。' },
    // Bringing a customer back is a change that can wait for a second person.
    reasonRequired: reopenNeedsApproval,
  });
  // Deleted is the end: nothing changes it.
  if (status === 'DELETED') return [];
  if (status === 'ACTIVE') return [suspend, close];
  if (status === 'SUSPENDED')
    return [reopen({ en: 'Reactivate customer', zh: '重新启用客户' }), close];
  return [reopen({ en: 'Reopen customer', zh: '重新开启客户' })];
}

type DrawerState = { mode: 'create' } | { mode: 'edit'; customer: Customer } | null;

/**
 * Customers. Markup is the prototype's renderCustomers (console-prototype.html:895-917):
 * .page > .pagehead (+ actions) > section.board (status tabs, .filters, table, .pager).
 */
export function CustomersPage() {
  const t = useT();
  const { can } = useAuth();
  // Active first: a closed customer is retired, and should not crowd the working list.
  const [tab, setTab] = useState<Tab>('ACTIVE');
  const [search, setSearch] = useState('');
  /** A change was only asked for: nothing has changed yet. */
  const [requested, setRequested] = useState(false);
  const createNeedsApproval = useApprovalRequired('CUSTOMER_CREATE');
  const updateNeedsApproval = useApprovalRequired('CUSTOMER_UPDATE');
  const [drawer, setDrawerState] = useState<DrawerState>(null);
  /** Opening or closing the panel clears whatever the last save said about itself. */
  const setDrawer = (next: DrawerState) => {
    setRequested(false);
    save.reset();
    setDrawerState(next);
  };

  /**
   * The status tab and the search both go to the API.
   *
   * They used to filter `query.data.rows` in the browser, which is one page of at most 50
   * customers — so the tabs described the slice the console happened to be holding, and a
   * customer past the first page was invisible to a search that should have found them. An
   * operator who cannot find a customer creates a second one.
   */
  const paging = usePaging(JSON.stringify([search, tab]));
  const query = useQuery({
    queryKey: ['customers', { search, tab, offset: paging.offset }],
    queryFn: () =>
      listCustomers({ search, status: tab === 'all' ? '' : tab, offset: paging.offset }),
  });

  /**
   * The tab counts, from their own endpoint under the same search.
   *
   * A second request rather than something derived from `rows`: counting the rows on screen
   * reports the page, not the status.
   */
  const countsQuery = useQuery({
    queryKey: ['customer-counts', { search }],
    queryFn: () => customerCounts(search),
  });
  const counts = countsQuery.data;
  const count = (k: Tab) =>
    counts ? (k === 'all' ? counts.ACTIVE + counts.SUSPENDED + counts.CLOSED : counts[k]) : 0;

  const rows = query.data?.rows ?? [];
  // `isSuccess &&`, not `?? false`: an absent answer is a request in flight or one that failed,
  // and neither is the endpoint telling us it is a stub. See components/ListNotice.
  const notWired = query.isSuccess && !query.data.wired;

  /** Our own organisation, offered as the provider of a new customer. */
  const defaults = useQuery({ queryKey: ['customer-ledger-defaults'], queryFn: getLedgerDefaults });

  /**
   * Saving.
   *
   * A create and an edit are different requests, so one mutation branches rather than two that
   * would both have to invalidate the same things. On success the list AND the counts are
   * invalidated: a new customer changes a tab's number, and a tab reading one less than the rows
   * under it is the kind of disagreement that makes an operator stop trusting the page.
   */
  const queryClient = useQueryClient();
  const save = useMutation({
    mutationFn: async (values: CustomerFormValues) => {
      if (drawer?.mode === 'edit') {
        const changes = customerDiff(drawer.customer, values);
        // Nothing changed: the API refuses an empty patch, and it is right to — a change-log row
        // recording that nothing happened is worse than no row.
        if (Object.keys(changes).length === 0) return drawer.customer;
        return updateCustomer(drawer.customer.customerId, {
          ...changes,
          ...(values.reason ? { reason: values.reason } : {}),
        });
      }
      return createCustomer(values);
    },
    onSuccess: async (result) => {
      if (isRequested(result)) setRequested(true);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['customers'] }),
        queryClient.invalidateQueries({ queryKey: ['customer-counts'] }),
      ]);
      setDrawerState(null);
    },
  });

  /**
   * Reads the balances from RooRooEx for every customer. The list is refetched on success: the
   * figures are stored server-side, and what the page shows is what the API now holds.
   */
  const refresh = useMutation({
    mutationFn: refreshCustomerBalances,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['customers'] }),
  });

  /** Which customers have their balances folded open. Kept here so a refetch does not close them. */
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const toggle = (id: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  /** Pulls the customers that exist on RooRooEx and not here. New ones show up in the list. */
  const sync = useMutation({
    mutationFn: syncCustomersFromRooRoo,
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: ['customers'] }),
        queryClient.invalidateQueries({ queryKey: ['customer-counts'] }),
      ]),
  });

  /** Closing, suspending and reopening. Its own request: a status is an action, not a field. */
  const changeStatus = useMutation({
    mutationFn: ({ id, to, reason }: { id: string; to: Customer['status']; reason?: string }) =>
      updateCustomer(id, { status: to, ...(reason ? { reason } : {}) }),
    onSuccess: async (result) => {
      if (isRequested(result)) setRequested(true);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['customers'] }),
        queryClient.invalidateQueries({ queryKey: ['customer-counts'] }),
      ]);
      setDrawerState(null);
    },
  });

  const columns: readonly Column<Customer>[] = [
    {
      id: 'customer',
      header: COPY.cols.customer,
      cell: (c) => (
        <>
          <span className="cname">{c.name}</span>
          <span className="st-sub mono">{c.customerId}</span>
          {c.ledgerCptyAccount ? (
            <button
              type="button"
              className="expander"
              aria-expanded={open.has(c.customerId)}
              aria-label={`${t(COPY.cols.balance)} — ${c.name}`}
              // The row opens the edit panel on click; this only folds the balances.
              onClick={(e) => {
                e.stopPropagation();
                toggle(c.customerId);
              }}
              onKeyDown={(e) => e.stopPropagation()}
            >
              <span aria-hidden="true">{open.has(c.customerId) ? '▾' : '▸'}</span>{' '}
              {t(COPY.cols.balance)} ({c.balances.length})
            </button>
          ) : null}
        </>
      ),
    },
    {
      id: 'cptyOrg',
      header: COPY.cols.cptyOrg,
      cell: (c) =>
        c.ledgerCptyOrg ? (
          <>
            <span className="mono">{c.ledgerCptyOrg}</span>
            <span className="st-sub mono">{c.ledgerProvider}</span>
          </>
        ) : (
          <span className="nomatch">{t(COPY.noAccount)}</span>
        ),
    },
    {
      id: 'cptyAccount',
      header: COPY.cols.cptyAccount,
      cell: (c) => c.ledgerCptyAccount ?? '–',
      mono: true,
    },
    {
      id: 'status',
      header: COPY.cols.status,
      cell: (c) => <span className={`st ${CUST_ST[c.status][1]}`}>{t(CUST_ST[c.status][0])}</span>,
    },
    { id: 'whitelist', header: COPY.cols.whitelist, cell: () => '–' },
    { id: 'deposits', header: COPY.cols.deposits, cell: () => '–', align: 'end' },
    { id: 'lastDeposit', header: COPY.cols.lastDeposit, cell: () => '–' },
    { id: 'lastChanged', header: COPY.cols.lastChanged, cell: () => '–' },
  ];

  /**
   * The folded-open panel: one row per currency, exactly the strings the API gave. Nothing is
   * added up — a sum across currencies means nothing, and a figure computed here would not be
   * RooRooEx's. Fiat or crypto is told from the code (see `currencyKind`).
   */
  const balancePanel = (c: Customer) =>
    open.has(c.customerId) ? (
      c.balances.length === 0 ? (
        <span className="st-sub">{t(COPY.noBalance)}</span>
      ) : (
        <table className="balances">
          <thead>
            <tr>
              <th scope="col">{t(COPY.balCols.currency)}</th>
              <th scope="col">{t(COPY.balCols.kind)}</th>
              <th scope="col" className="r">
                {t(COPY.balCols.balance)}
              </th>
              <th scope="col" className="r">
                {t(COPY.balCols.available)}
              </th>
              <th scope="col">{t(COPY.balCols.asOf)}</th>
            </tr>
          </thead>
          <tbody>
            {c.balances.map((b) => (
              <tr key={b.currency}>
                <td className="mono">
                  {c.ledgerCptyOrg && c.ledgerCptyAccount ? (
                    // The account's events in this asset, on the History Events page.
                    <Link
                      to={historyEventsPath({
                        provider: c.ledgerProvider,
                        cptyOrg: c.ledgerCptyOrg,
                        cptyLe: c.ledgerCptyAccount,
                        currency: b.currency,
                      })}
                      title={t(COPY.viewHistory)}
                      aria-label={`${t(COPY.viewHistory)}: ${b.currency}`}
                      onClick={(e) => e.stopPropagation()}
                    >
                      {b.currency}
                    </Link>
                  ) : (
                    b.currency
                  )}
                </td>
                <td>{t(currencyKind(b.currency) === 'FIAT' ? COPY.fiat : COPY.crypto)}</td>
                <td className="r mono">{b.balance}</td>
                <td className="r mono">{b.available}</td>
                <td className="mono">{b.asOf}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )
    ) : null;

  const tabs: readonly [Tab, Bilingual][] = [
    ['all', COPY.all],
    ['ACTIVE', CUST_ST.ACTIVE[0]],
    ['SUSPENDED', CUST_ST.SUSPENDED[0]],
    ['CLOSED', CUST_ST.CLOSED[0]],
    ['DELETED', CUST_ST.DELETED[0]],
  ];

  return (
    <div className="page">
      {requested ? <RequestSentNotice /> : null}
      <PageHead
        title={COPY.title}
        lead={COPY.lead}
        actions={
          <>
            <button
              type="button"
              className="btn"
              disabled={sync.isPending}
              onClick={() => sync.mutate()}
            >
              {t(sync.isPending ? COPY.syncing : COPY.sync)}
            </button>
            <button
              type="button"
              className="btn"
              disabled={refresh.isPending}
              onClick={() => refresh.mutate()}
            >
              {t(refresh.isPending ? COPY.refreshing : COPY.refresh)}
            </button>
            <button type="button" className="btn" disabled>
              {t(COPY.export)}
            </button>
            <button
              type="button"
              className="btn primary"
              onClick={() => setDrawer({ mode: 'create' })}
            >
              {t(COPY.newCustomer)}
            </button>
          </>
        }
      />

      {sync.isSuccess ? (
        <div className="callout" role="status">
          <span>
            <b>{t(COPY.synced)}</b> {sync.data.created} {t(COPY.syncCreated)} · {sync.data.existing}{' '}
            {t(COPY.syncExisting)}
            {sync.data.requested > 0 ? ` · ${sync.data.requested} ${t(COPY.syncRequested)}` : ''}
            {sync.data.skipped.length > 0 ? (
              <span className="st-sub">
                {t(COPY.syncSkipped)}{' '}
                {sync.data.skipped
                  .map((s) => `${s.cptyOrg}/${s.cptyAccount} (${s.reason})`)
                  .join('; ')}
              </span>
            ) : null}
            {sync.data.failures.length > 0 ? (
              <span className="st-sub">
                {t(COPY.refreshFailedFor)}{' '}
                {sync.data.failures.map((f) => `${f.cptyOrg} (${f.reason})`).join('; ')}
              </span>
            ) : null}
          </span>
        </div>
      ) : null}
      {sync.isError ? (
        <div className="callout" role="alert">
          <span>
            <b>{t(COPY.syncFailed)}</b> {sync.error instanceof Error ? sync.error.message : null}
          </span>
        </div>
      ) : null}
      {refresh.isSuccess ? (
        <div className="callout" role="status">
          <span>
            <b>{t(COPY.refreshed)}</b> {refresh.data.accounts} {t(COPY.refreshCounts)} ·{' '}
            {refresh.data.balances}
            {refresh.data.failures.length > 0 ? (
              <span className="st-sub">
                {t(COPY.refreshFailedFor)}{' '}
                {refresh.data.failures.map((f) => `${f.cptyOrg} (${f.reason})`).join('; ')}
              </span>
            ) : null}
          </span>
        </div>
      ) : null}
      {refresh.isError ? (
        <div className="callout" role="alert">
          <span>
            <b>{t(COPY.refreshFailed)}</b>{' '}
            {refresh.error instanceof Error ? refresh.error.message : null}
          </span>
        </div>
      ) : null}

      <ListNotice
        error={query.error}
        notWired={notWired}
        onRetry={() => {
          void query.refetch();
        }}
      />

      <section className="board" aria-label={t(COPY.title)}>
        <div className="tabs" role="tablist">
          {tabs.map(([k, l]) => (
            <button
              key={k}
              type="button"
              role="tab"
              className={`tab${tab === k ? ' on' : ''}`}
              aria-selected={tab === k}
              onClick={() => setTab(k)}
            >
              {t(l)}
              <b>{count(k)}</b>
            </button>
          ))}
        </div>
        <div className="filters">
          <div className="field grow">
            <label htmlFor="cq">{t(COPY.searchL)}</label>
            <input
              id="cq"
              type="search"
              value={search}
              placeholder={t(COPY.searchPh)}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <span className="meta">
            {rows.length} {t(COPY.shown)}
          </span>
        </div>

        <DataTable
          rows={rows}
          columns={columns}
          empty={query.isError ? COPY.emptyFailed : COPY.empty}
          onRowClick={(c) => setDrawer({ mode: 'edit', customer: c })}
          renderDetail={balancePanel}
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
        open={drawer !== null}
        title={drawer?.mode === 'edit' ? COPY.editTitle : COPY.newCustomer}
        onClose={() => setDrawer(null)}
      >
        {drawer ? (
          <CustomerForm
            mode={drawer.mode}
            customer={drawer.mode === 'edit' ? drawer.customer : undefined}
            defaultProvider={defaults.data?.provider ?? null}
            needsApproval={drawer.mode === 'edit' ? updateNeedsApproval : createNeedsApproval}
            // Keyed so the form is built again once the default arrives: it is only an
            // initial value, and the answer can come after the drawer has opened.
            key={`${drawer.mode}-${defaults.data?.provider ?? ''}`}
            onSubmit={(values) => save.mutate(values)}
          />
        ) : null}
        {drawer?.mode === 'edit' && can('CUSTOMER_EDIT') && drawer.customer.status !== 'DELETED' ? (
          <StatusActions
            // Re-keyed per customer so a pending confirmation never carries to another one.
            key={drawer.customer.customerId}
            actions={statusActions(drawer.customer.status, updateNeedsApproval)}
            pending={changeStatus.isPending}
            error={changeStatus.isError ? changeStatus.error.message : null}
            onRun={(to, reason) =>
              changeStatus.mutate({
                id: drawer.customer.customerId,
                to: to as Customer['status'],
                ...(reason ? { reason } : {}),
              })
            }
          />
        ) : null}
        {/* A refused save keeps the panel open with the operator's input in it. Closing it would
            throw away what they typed to show them an error about it. */}
        {drawer && save.isError ? (
          <div className="callout" role="alert" style={{ marginTop: 12 }}>
            <span>
              <b>{t(SAVE_FAILED)}</b> {save.error instanceof Error ? save.error.message : null}
              {isApiError(save.error) && save.error.requestId ? (
                <span className="st-sub mono">{save.error.requestId}</span>
              ) : null}
            </span>
          </div>
        ) : null}
      </Drawer>
    </div>
  );
}
