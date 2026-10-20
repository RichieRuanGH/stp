import type { Bilingual } from '@stp/shared';
import { customerLabel, shortId } from '../../lib/customer-label';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { listCustomers } from '../../api/customers';
import { isApiError } from '../../api/errors';
import type { WhitelistEntry } from '../../api/types';
import {
  checkWhitelistAccount,
  createWhitelistEntry,
  listWhitelist,
  updateWhitelistEntry,
  whitelistCounts,
  whitelistDiff,
  type AccountUser,
  type NewWhitelistEntry,
} from '../../api/whitelist';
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
import { StatusActions } from '../../components/StatusActions';
import { usePaging } from '../../lib/use-paging';
import { SharedAccountConfirm } from './SharedAccountConfirm';
import { WhitelistAssets } from './WhitelistAssets';
import { WhitelistForm } from './WhitelistForm';

/** Copy from the prototype's renderWhitelist (console-prototype.html:1065-1086). */
const COPY = {
  title: { en: 'Whitelist', zh: '白名单' },
  lead: {
    // Dual approval is a later sprint (Richie, 2026-10-07); WHITELIST_CREATE and
    // WHITELIST_UPDATE are seeded LOG_ONLY, so every change here is immediate.
    en: 'Bank accounts and wallet addresses that identify which customer sent a deposit. Only active entries are used for matching. Adding, changing and disabling all take effect immediately and are recorded in the audit log.',
    zh: '用于识别入金客户的银行账户和钱包地址。只有启用的条目参与匹配。新增、修改和停用均立即生效，并记入审计日志。',
  },
  export: { en: 'Export CSV', zh: '导出 CSV' },
  addEntry: { en: 'Add entry', zh: '新增条目' },
  editTitle: { en: 'Edit whitelist entry', zh: '修改白名单条目' },
  allTab: { en: 'All entries', zh: '全部' },
  bankTab: { en: 'Bank accounts', zh: '银行账户' },
  cryptoTab: { en: 'Crypto addresses', zh: '加密地址' },
  searchL: { en: 'Search', zh: '搜索' },
  searchPh: {
    en: 'Label, account holder, customer',
    zh: '名称、户名、客户',
  },
  status: { en: 'Status', zh: '状态' },
  customer: { en: 'Customer', zh: '客户' },
  all: { en: 'All', zh: '全部' },
  shown: { en: 'shown', zh: '条' },
  empty: { en: 'No whitelist entries yet.', zh: '暂无白名单条目。' },
  // A failed request is not an empty whitelist, and the difference matters here more than
  // anywhere: "this account is not whitelisted" is a decision about someone's money.
  emptyFailed: {
    en: 'Nothing to show — the list could not be loaded.',
    zh: '无内容可显示——列表加载失败。',
  },
  pager: {
    en: 'Currencies are shown exactly as the channel sends them.',
    zh: '币种按渠道原样显示。',
  },
  cols: {
    label: { en: 'Label', zh: '名称' },
    customer: { en: 'Customer', zh: '客户' },
    type: { en: 'Type', zh: '类型' },
    currency: { en: 'Currency', zh: '币种' },
    identifier: { en: 'Account or address', zh: '账户或地址' },
    status: { en: 'Status', zh: '状态' },
  },
  bank: { en: 'Bank', zh: '银行' },
  crypto: { en: 'Crypto', zh: '加密' },
} as const;

/** The prototype's WL_ST (console-prototype.html:791-795). */
const WL_ST: Record<WhitelistEntry['status'], readonly [Bilingual, string]> = {
  ACTIVE: [{ en: 'Active', zh: '启用' }, 's-done'],
  DISABLED: [{ en: 'Disabled', zh: '已停用' }, 's-new'],
};

type Tab = 'all' | 'bank' | 'crypto';
/** The API's own message is shown: its refusals are the ones an operator can act on. */
const SAVE_FAILED = { en: 'Could not save:', zh: '保存失败：' } as const;

type DrawerState = { mode: 'create' } | { mode: 'edit'; entry: WhitelistEntry } | null;

/**
 * What `WhitelistForm` submits.
 *
 * The form's own values are built from a schema that changes with the chosen kind, so it hands
 * back `unknown` and this is where the shape is named. The institution code and the account
 * number are as typed — never normalised here, because `customer.check_account_parts` is the
 * authority and a second copy would drift from it.
 */
type FormValues = {
  readonly customerId: string;
  readonly entryType: NewWhitelistEntry['entryType'];
  readonly label: string;
  readonly currencies: readonly string[];
  readonly note: string;
  readonly institutionCode?: string;
  readonly accountNumber?: string;
  readonly address?: string;
  readonly network?: string;
  readonly tag?: string;
  readonly reason?: string;
  /** Why the account is added although another customer uses it (asked for, then sent). */
  readonly sharedAccountReason?: string;
};

/** Thrown when the account is already used by another customer: the operator must confirm. */
class SharedAccountNeeded extends Error {
  constructor(
    readonly others: readonly AccountUser[],
    readonly values: FormValues,
  ) {
    super('account shared');
  }
}

/**
 * Whitelist. Markup is the prototype's renderWhitelist (console-prototype.html:1065-1086):
 * .page > .pagehead (+ actions) > section.board (type tabs, .filters, table, .pager).
 */
export function WhitelistPage() {
  const t = useT();
  const { can } = useAuth();
  const [params, setParams] = useSearchParams();
  const [drawer, setDrawerState] = useState<DrawerState>(null);
  const setDrawer = (next: DrawerState) => {
    setRequested(false);
    save.reset();
    setShared(null);
    setDrawerState(next);
  };
  const [search, setSearch] = useState('');
  // Active first: a disabled entry is retired, and should not crowd the working list.
  const [status, setStatus] = useState('ACTIVE');
  const [customer, setCustomer] = useState('');
  /** The account being added is used by another customer: waiting for the operator to confirm. */
  const [shared, setShared] = useState<{
    readonly others: readonly AccountUser[];
    readonly values: FormValues;
  } | null>(null);
  /** A change was only asked for: nothing has changed yet. */
  const [requested, setRequested] = useState(false);
  const createNeedsApproval = useApprovalRequired('WHITELIST_CREATE');
  const updateNeedsApproval = useApprovalRequired('WHITELIST_UPDATE');

  // An unrecognised tab value falls back to "all" rather than blanking the page.
  const rawTab = params.get('tab');
  const tab: Tab = rawTab === 'bank' || rawTab === 'crypto' ? rawTab : 'all';

  /**
   * One request for the tab being shown, not two for both kinds.
   *
   * It used to fetch BANK and CRYPTO separately and concatenate them for the All tab, which made
   * "all" mean "the first page of each" — and the two pages interleaved by nothing, so the list
   * was not in any order an operator could predict. The API answers the All tab directly.
   *
   * The search, the status and the customer filter all go to the API too. The local search used
   * to look inside `accountFields` and `address`, which the API deliberately refuses to search:
   * confirming an account number by searching for it is the question the masking exists to
   * refuse, and a filter that does it locally over masked values was only ever matching `****`.
   */
  const paging = usePaging(JSON.stringify([tab, search, status, customer]));
  const listQ = useQuery({
    queryKey: ['whitelist', { tab, search, status, customer, offset: paging.offset }],
    queryFn: () =>
      listWhitelist({
        offset: paging.offset,
        ...(tab === 'all' ? {} : { kind: tab === 'bank' ? 'BANK' : 'CRYPTO' }),
        ...(customer ? { customerId: customer } : {}),
        ...(status ? { status: status as WhitelistEntry['status'] } : {}),
        search,
      }),
  });

  /** The tab counts, from their own endpoint under the same search, status and customer filter. */
  const countsQ = useQuery({
    queryKey: ['whitelist-counts', { search, customer, status }],
    queryFn: () =>
      whitelistCounts({
        ...(customer ? { customerId: customer } : {}),
        ...(status ? { status } : {}),
        search,
      }),
  });

  const counts = countsQ.data;

  /** The customer picker's options, now that the customer API is wired. */
  const customersQ = useQuery({
    queryKey: ['customers', 'options'],
    queryFn: () => listCustomers({ search: '', status: '', limit: 100 }),
  });
  const customerOptions = (customersQ.data?.rows ?? []).map((c) => ({
    id: c.customerId,
    name: customerLabel(c.name, c.customerId),
  }));

  /**
   * The form's customer list: customers that can be credited (Active) only. A closed or suspended
   * customer must not get a new account, so it is not offered. The filter above keeps every
   * customer, because entries of a closed one are still there to look at; when an existing entry is
   * edited, its own customer stays in the list so the form does not lose it.
   */
  const activeQ = useQuery({
    queryKey: ['customers', 'options', 'active'],
    queryFn: () => listCustomers({ search: '', status: 'ACTIVE', limit: 100 }),
  });
  const formCustomers = (activeQ.data?.rows ?? []).map((c) => ({
    id: c.customerId,
    name: customerLabel(c.name, c.customerId),
  }));
  const ownerId = drawer?.mode === 'edit' ? drawer.entry.customerId : null;
  const owner = ownerId ? customerOptions.find((c) => c.id === ownerId) : undefined;
  const formOptions =
    owner && !formCustomers.some((c) => c.id === owner.id)
      ? [...formCustomers, owner]
      : formCustomers;

  // `isSuccess &&`, not `?? false`: an absent answer is a request in flight or one that failed,
  // and neither is the endpoint telling us it is a stub. See components/ListNotice.
  const notWired = listQ.isSuccess && !listQ.data.wired;

  /**
   * The rows are the API's answer, unfiltered: search, status, customer and kind are all
   * parameters of the request. Filtering a page of rows here would describe the slice the
   * console happened to hold, and an entry missing from this list reads as an account nobody
   * whitelisted.
   */
  const rows = listQ.data?.rows ?? [];

  /**
   * Saving.
   *
   * An edit sends only the label, the note and the status — `UpdateWhitelistEntryDto` takes
   * nothing else, because the type and the account details are frozen. Changing an account is
   * adding a different one: a new entry, and a disable of this one — which keeps the history of
   * what used to belong to the customer.
   */
  const queryClient = useQueryClient();
  const save = useMutation({
    mutationFn: async (values: FormValues) => {
      if (drawer?.mode === 'edit') {
        const changes = whitelistDiff(drawer.entry, {
          label: values.label,
          note: values.note || null,
        });
        if (Object.keys(changes).length === 0) return drawer.entry;
        return updateWhitelistEntry(drawer.entry.entryId, {
          ...changes,
          ...(values.reason ? { reason: values.reason } : {}),
        });
      }
      const account = {
        customerId: values.customerId,
        entryType: values.entryType,
        ...(values.entryType === 'BANK'
          ? {
              institutionCode: values.institutionCode ?? null,
              accountNumber: values.accountNumber ?? null,
            }
          : {
              address: values.address ?? null,
              network: values.network ?? null,
              tag: values.tag || null,
            }),
      } as const;
      // Another customer using this account is allowed, but only knowingly: ask first.
      if (!values.sharedAccountReason) {
        const others = await checkWhitelistAccount(account);
        if (others.length > 0) throw new SharedAccountNeeded(others, values);
      }
      return createWhitelistEntry({
        customerId: values.customerId,
        entryType: values.entryType,
        label: values.label,
        currencies: values.currencies,
        note: values.note || null,
        reason: values.reason,
        ...(values.sharedAccountReason ? { sharedAccountReason: values.sharedAccountReason } : {}),
        // `exactOptionalPropertyTypes` is on, so a key present-but-undefined is not the same
        // as an absent one — and absent is what "this kind has no such field" means.
        ...(values.entryType === 'BANK'
          ? {
              institutionCode: values.institutionCode ?? null,
              accountNumber: values.accountNumber ?? null,
            }
          : {
              address: values.address ?? null,
              network: values.network ?? null,
              tag: values.tag || null,
            }),
      });
    },
    onError: (e) => {
      if (e instanceof SharedAccountNeeded) setShared({ others: e.others, values: e.values });
    },
    onSuccess: async (result) => {
      if (isRequested(result) || ('requestIds' in result && result.requestIds.length > 0)) {
        setRequested(true);
      }
      setShared(null);
      // Both: a new entry changes a tab's number, and a tab disagreeing with the rows under it
      // is what makes an operator stop trusting the page.
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['whitelist'] }),
        queryClient.invalidateQueries({ queryKey: ['whitelist-counts'] }),
      ]);
      setDrawerState(null);
    },
  });

  /** Disabling and enabling. Its own request: a status is an action, not a field. */
  const changeStatus = useMutation({
    mutationFn: ({
      id,
      to,
      reason,
    }: {
      id: string;
      to: WhitelistEntry['status'];
      reason?: string;
    }) => updateWhitelistEntry(id, { status: to, ...(reason ? { reason } : {}) }),
    onSuccess: async (result) => {
      if (isRequested(result)) setRequested(true);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['whitelist'] }),
        queryClient.invalidateQueries({ queryKey: ['whitelist-counts'] }),
      ]);
      setDrawerState(null);
    },
  });

  // Column set and cell treatments follow the prototype's renderWlRows
  // (console-prototype.html:1093-1116): .cname label, .ch type tag, mono currency,
  // the institution code as a chip before the account, network as a sub-line for crypto.
  const columns: readonly Column<WhitelistEntry>[] = [
    { id: 'label', header: COPY.cols.label, cell: (e) => <span className="cname">{e.label}</span> },
    {
      id: 'customer',
      header: COPY.cols.customer,
      cell: (e) => (
        <>
          {e.customerName}
          <span className="st-sub mono">{shortId(e.customerId)}</span>
        </>
      ),
    },
    {
      id: 'type',
      header: COPY.cols.type,
      cell: (e) => (
        <span className="ch">
          <i>{t(e.entryType === 'BANK' ? COPY.bank : COPY.crypto)}</i>
        </span>
      ),
    },
    { id: 'currency', header: COPY.cols.currency, cell: (e) => e.currency, mono: true },
    {
      id: 'identifier',
      header: COPY.cols.identifier,
      cell: (e) =>
        e.entryType === 'BANK' ? (
          <>
            {e.institutionCode ? <span className="fmt">{e.institutionCode}</span> : null}
            <span className="mono">{e.accountNumber ?? '—'}</span>
          </>
        ) : (
          <>
            <span className="mono trunc">{e.address}</span>
            <span className="st-sub mono">{e.network}</span>
          </>
        ),
    },
    {
      id: 'status',
      header: COPY.cols.status,
      cell: (e) => <span className={`st ${WL_ST[e.status][1]}`}>{t(WL_ST[e.status][0])}</span>,
    },
  ];

  const tabs: readonly [Tab, Bilingual, number][] = [
    ['all', COPY.allTab, (counts?.BANK ?? 0) + (counts?.CRYPTO ?? 0)],
    ['bank', COPY.bankTab, counts?.BANK ?? 0],
    ['crypto', COPY.cryptoTab, counts?.CRYPTO ?? 0],
  ];

  const setTab = (next: Tab) => {
    const p = new URLSearchParams(params);
    if (next === 'all') p.delete('tab');
    else p.set('tab', next);
    setParams(p, { replace: true });
  };

  return (
    <div className="page">
      {requested ? <RequestSentNotice /> : null}
      <PageHead
        title={COPY.title}
        lead={COPY.lead}
        actions={
          <>
            <button type="button" className="btn" disabled>
              {t(COPY.export)}
            </button>
            <button
              type="button"
              className="btn primary"
              onClick={() => setDrawer({ mode: 'create' })}
            >
              {t(COPY.addEntry)}
            </button>
          </>
        }
      />

      <ListNotice
        error={listQ.error}
        notWired={notWired}
        onRetry={() => {
          void listQ.refetch();
          void countsQ.refetch();
        }}
      />

      <section className="board" aria-label={t(COPY.title)}>
        <div className="tabs" role="tablist">
          {tabs.map(([k, l, n]) => (
            <button
              key={k}
              type="button"
              role="tab"
              className={`tab${tab === k ? ' on' : ''}`}
              aria-selected={tab === k}
              onClick={() => setTab(k)}
            >
              {t(l)}
              <b>{n}</b>
            </button>
          ))}
        </div>

        <div className="filters">
          <div className="field grow">
            <label htmlFor="wq">{t(COPY.searchL)}</label>
            <input
              id="wq"
              type="search"
              value={search}
              placeholder={t(COPY.searchPh)}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="ws">{t(COPY.status)}</label>
            <select id="ws" value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="">{t(COPY.all)}</option>
              {(Object.keys(WL_ST) as WhitelistEntry['status'][]).map((k) => (
                <option key={k} value={k}>
                  {t(WL_ST[k][0])}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="wc">{t(COPY.customer)}</label>
            <select id="wc" value={customer} onChange={(e) => setCustomer(e.target.value)}>
              <option value="">{t(COPY.all)}</option>
              {customerOptions.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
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
          empty={listQ.isError ? COPY.emptyFailed : COPY.empty}
          onRowClick={(e) => setDrawer({ mode: 'edit', entry: e })}
        />

        <Pager
          total={listQ.data?.total ?? 0}
          shown={rows.length}
          offset={paging.offset}
          note={rows.length === 0 && paging.offset === 0 ? COPY.pager : undefined}
          onPrev={paging.prev}
          onNext={paging.next}
        />
      </section>

      <Drawer
        open={drawer !== null}
        title={drawer?.mode === 'edit' ? COPY.editTitle : COPY.addEntry}
        onClose={() => setDrawer(null)}
      >
        {shared ? (
          <SharedAccountConfirm
            others={shared.others}
            pending={save.isPending}
            onConfirm={(why) => save.mutate({ ...shared.values, sharedAccountReason: why })}
            onCancel={() => setShared(null)}
          />
        ) : null}
        {drawer ? (
          <WhitelistForm
            mode={drawer.mode}
            entry={drawer.mode === 'edit' ? drawer.entry : undefined}
            customers={formOptions}
            needsApproval={drawer.mode === 'edit' ? updateNeedsApproval : createNeedsApproval}
            assetsSection={
              drawer.mode === 'edit' && can('CUSTOMER_EDIT') ? (
                <WhitelistAssets
                  key={`assets-${drawer.entry.entryId}`}
                  entry={drawer.entry}
                  onRequested={() => setRequested(true)}
                  onRemovedSelf={() => setDrawerState(null)}
                />
              ) : undefined
            }
            onSubmit={(values) => save.mutate(values as FormValues)}
          />
        ) : null}
        {drawer?.mode === 'edit' && can('CUSTOMER_EDIT') ? (
          <StatusActions
            key={drawer.entry.entryId}
            actions={
              drawer.entry.status === 'ACTIVE'
                ? [
                    {
                      to: 'DISABLED',
                      label: { en: 'Disable entry', zh: '停用条目' },
                      confirm: {
                        en: 'A disabled entry no longer identifies the sender of a deposit. Deposits from it will not match this customer.',
                        zh: '停用后该条目不再用于识别付款方，来自它的入金将无法匹配到该客户。',
                      },
                      danger: true,
                    },
                  ]
                : [
                    {
                      to: 'ACTIVE',
                      label: { en: 'Enable entry', zh: '启用条目' },
                      confirm: {
                        en: 'The entry identifies the sender of deposits again. Refused if another active entry already has the same account.',
                        zh: '该条目将重新用于识别付款方。如果已有另一条启用条目使用同一账户，会被拒绝。',
                      },
                      // Re-enabling is a change that can wait for a second person.
                      reasonRequired: updateNeedsApproval,
                    },
                  ]
            }
            pending={changeStatus.isPending}
            error={changeStatus.isError ? changeStatus.error.message : null}
            onRun={(to, reason) =>
              changeStatus.mutate({
                id: drawer.entry.entryId,
                to: to as WhitelistEntry['status'],
                ...(reason ? { reason } : {}),
              })
            }
          />
        ) : null}
        {/* A refused save keeps the panel open with the operator's input in it. Closing it would
            throw away what they typed in order to show them an error about it. */}
        {drawer && save.isError && !(save.error instanceof SharedAccountNeeded) ? (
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
