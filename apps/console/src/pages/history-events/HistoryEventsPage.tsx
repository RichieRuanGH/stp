import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  exportHistoryEventsCsv,
  listHistoryCurrencies,
  listHistoryEvents,
  refreshHistoryEvents,
  refreshHistoryEventsIfStale,
  type UpdateMode,
  type HistoryEvent,
  type HistoryEventFilters,
  type HistorySyncSummary,
} from '../../api/history-events';
import { isApiError } from '../../api/errors';
import { safeStorage } from '../../app/safe-storage';
import { useT } from '../../app/lang-state';
import { DataTable, type Column } from '../../components/DataTable';
import { Drawer } from '../../components/Drawer';
import { ListNotice } from '../../components/ListNotice';
import { PageHead } from '../../components/PageHead';
import { MultiSelect } from '../../components/MultiSelect';
import { Pager } from '../../components/Pager';
import { SplitButton } from '../../components/SplitButton';
import { SideNotice, SideNoticeStack } from '../../components/SideNotice';
import { formatTime, type DisplayTz } from '../../lib/format-time';
import { usePaging } from '../../lib/use-paging';

const COPY = {
  title: { en: 'History Events', zh: '历史事件' },
  lead: {
    en: "Deposits and withdrawals recorded on Integral for our customers' accounts, as stored here. The list is read from this system's own table; Update and opening the page read new events from Integral; an account's whole history is read the first time. An event is marked STP when its external transaction id is one this system sent.",
    zh: 'Integral 上记录的我方客户账户入金与出金事件，读取自本系统自己的数据表。点击“更新”或打开页面时会从 Integral 读取新事件，账户首次读取时会载入全部历史。外部交易 ID 是本系统发出的事件标记为 STP。',
  },
  update: { en: 'Update', zh: '更新' },
  updating: { en: 'Updating…', zh: '更新中…' },
  fullUpdate: { en: 'Full update', zh: '全量更新' },
  updateMenu: { en: 'Choose how to update', zh: '选择更新方式' },
  modeUpdateHint: { en: 'Read events from today on', zh: '读取今天起的事件' },
  modeFullHint: {
    en: "Read every account's whole history again",
    zh: '重新读取每个账户的全部历史',
  },
  fullPending: {
    en: "Reading every account's whole history from Integral. This can take a while.",
    zh: '正在从 Integral 读取每个账户的全部历史，可能需要一些时间。',
  },
  export: { en: 'Export CSV', zh: '导出 CSV' },
  exporting: { en: 'Exporting…', zh: '导出中…' },
  exportFailed: { en: 'Could not export:', zh: '导出失败：' },
  updated: { en: 'Read from Integral:', zh: '已从 Integral 读取：' },
  updateFailed: { en: 'Could not update from Integral:', zh: '从 Integral 更新失败：' },
  accounts: { en: 'accounts', zh: '个账户' },
  events: { en: 'events', zh: '条事件' },
  newEvents: { en: 'new', zh: '条新增' },
  loadedInFull: { en: 'accounts loaded with their full history', zh: '个账户已载入全部历史' },
  balancesRefreshed: { en: 'balances refreshed for', zh: '已刷新余额的账户：' },
  failedFor: { en: 'Could not be read for', zh: '以下账户读取失败：' },
  checking: { en: 'Checking Integral for new events…', zh: '正在向 Integral 检查新事件…' },
  lastRefreshed: { en: 'Last refreshed', zh: '上次刷新' },
  neverRefreshed: { en: 'Not refreshed yet', zh: '尚未刷新' },
  zone: { en: 'Time zone', zh: '时区' },
  cptyOrg: { en: 'Customer organisation', zh: '客户组织' },
  cptyLe: { en: 'Legal entity', zh: '法人实体' },
  searchPh: { en: 'Contains…', zh: '包含…' },
  currency: { en: 'Currency', zh: '币种' },
  all: { en: 'All', zh: '全部' },
  clearCurrencies: { en: 'Clear selection', zh: '清除选择' },
  currenciesChosen: { en: 'currencies', zh: '种币种' },
  account: { en: 'Account', zh: '账户' },
  accountExact: { en: 'Showing exactly this account.', zh: '仅显示这一个账户。' },
  clearAccount: { en: 'Clear filter', zh: '清除筛选' },
  apply: { en: 'Apply', zh: '应用' },
  clearAll: { en: 'Clear all', zh: '清除全部' },
  close: { en: 'Close', zh: '关闭' },
  created: { en: 'Created', zh: '创建时间' },
  refreshed: { en: 'Refreshed', zh: '刷新时间' },
  detail: { en: 'Event', zh: '事件' },
  fromDate: { en: 'From', zh: '起始日期' },
  toDate: { en: 'To', zh: '截止日期' },
  rangeInvalid: {
    en: 'The end date is before the start date.',
    zh: '截止日期早于起始日期。',
  },
  shown: { en: 'shown', zh: '条' },
  empty: { en: 'No events match.', zh: '没有符合条件的事件。' },
  emptyFailed: {
    en: 'Nothing to show — the list could not be loaded.',
    zh: '无内容可显示——列表加载失败。',
  },
  pager: { en: 'No events match.', zh: '没有符合条件的事件。' },
  deposit: { en: 'Deposit', zh: '入金' },
  withdraw: { en: 'Withdraw', zh: '出金' },
  stp: { en: 'STP', zh: 'STP' },
  external: { en: 'External', zh: '外部' },
  cols: {
    transactionId: { en: 'Transaction ID', zh: '交易 ID' },
    type: { en: 'Type', zh: '类型' },
    cptyOrg: { en: 'Customer org', zh: '客户组织' },
    cptyLe: { en: 'Legal entity', zh: '法人实体' },
    currency: { en: 'Currency', zh: '币种' },
    amount: { en: 'Amount', zh: '金额' },
    balance: { en: 'Balance (broker side)', zh: '余额（经纪商视角）' },
    external: { en: 'External transaction ID', zh: '外部交易 ID' },
    ticket: { en: 'Ticket', zh: 'Ticket' },
    notes: { en: 'Notes', zh: '备注' },
    user: { en: 'User', zh: '用户' },
    source: { en: 'Source', zh: '来源' },
  },
} as const satisfies Record<string, unknown>;

/** What the time zone switch shows. */
const ZONES: readonly (readonly [DisplayTz, string])[] = [
  ['UTC', 'UTC'],
  ['Australia/Sydney', 'AU'],
];
const TZ_KEY = 'stp.history-events.tz';

function storedTz(): DisplayTz {
  const v = safeStorage.get(TZ_KEY);
  return v === 'Australia/Sydney' ? v : 'UTC';
}

const zoneLabel = (tz: DisplayTz) => ZONES.find(([z]) => z === tz)?.[1] ?? tz;

/** Whether the event came from a transaction made through this system. */
function SourceBadge({ event }: { readonly event: HistoryEvent }) {
  const t = useT();
  return (
    <span className={`st ${event.sourceStp ? 's-done' : 's-new'}`}>
      {t(event.sourceStp ? COPY.stp : COPY.external)}
    </span>
  );
}

/** Everything about one event, as the panel a click on its row opens shows it. */
function EventDetail({ event, tz }: { readonly event: HistoryEvent; readonly tz: DisplayTz }) {
  const t = useT();
  const zone = zoneLabel(tz);
  const row = (label: string, value: ReactNode) => (
    <>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </>
  );
  const none = '–';
  return (
    <dl className="kv">
      {row(t(COPY.cols.transactionId), <span className="mono">{event.transactionId}</span>)}
      {row(t(COPY.cols.type), t(event.eventType === 'Deposit' ? COPY.deposit : COPY.withdraw))}
      {row(t(COPY.cols.source), <SourceBadge event={event} />)}
      {row(t(COPY.cols.cptyOrg), <span className="mono">{event.cptyOrg}</span>)}
      {row(t(COPY.cols.cptyLe), <span className="mono">{event.cptyLe}</span>)}
      {row(t(COPY.cols.currency), <span className="mono">{event.currency}</span>)}
      {row(t(COPY.cols.amount), <span className="mono">{event.amount}</span>)}
      {row(t(COPY.cols.balance), <span className="mono">{event.balance}</span>)}
      {row(
        t(COPY.cols.external),
        event.externalTransactionId ? (
          <span className="mono">{event.externalTransactionId}</span>
        ) : (
          none
        ),
      )}
      {row(t(COPY.cols.ticket), event.ticket ?? none)}
      {row(
        t(COPY.cols.notes),
        event.notes ? <span style={{ whiteSpace: 'pre-wrap' }}>{event.notes}</span> : none,
      )}
      {row(t(COPY.cols.user), event.user ?? none)}
      {row(
        `${t(COPY.created)} (${zone})`,
        <span className="mono">{formatTime(event.createdDate, tz)}</span>,
      )}
      {row(
        `${t(COPY.refreshed)} (${zone})`,
        <span className="mono">{formatTime(event.refreshedAt, tz)}</span>,
      )}
    </dl>
  );
}

/** What a sync did, in one line. */
function SummaryLine({ summary }: { readonly summary: HistorySyncSummary }) {
  const t = useT();
  return (
    <>
      {summary.ledgers} {t(COPY.accounts)} · {summary.events} {t(COPY.events)} · {summary.inserted}{' '}
      {t(COPY.newEvents)}
      {summary.backfilled > 0 ? ` · ${summary.backfilled} ${t(COPY.loadedInFull)}` : ''}
      {summary.balanceRefresh.ledgers > 0
        ? ` · ${t(COPY.balancesRefreshed)} ${summary.balanceRefresh.ledgers}`
        : ''}
    </>
  );
}

const errorText = (e: unknown): string => (e instanceof Error ? e.message : '');

/**
 * A card about something that happened. What goes in it is kept as data and turned into words when
 * the card is drawn, so a card shown while the language is switched reads in the new language.
 */
type NoticeBody =
  | { readonly kind: 'result'; readonly summary: HistorySyncSummary }
  | { readonly kind: 'update-failed'; readonly message: string; readonly requestId: string | null }
  | { readonly kind: 'export-failed'; readonly message: string };
type Notice = NoticeBody & { readonly id: number };

/** The conditions a search is made of: every filter field, and not the time zone (a display choice). */
type Conditions = Omit<HistoryEventFilters, 'tz'>;

/**
 * The address that stands for a set of conditions: only what is set, in the same names a link
 * uses. The page keeps the address equal to what it shows, so reloading it, or sending the address
 * to someone, gives the same search.
 */
function searchParamsOf(c: Conditions): URLSearchParams {
  const out = new URLSearchParams();
  if (c.cptyOrg) out.set('cptyOrg', c.cptyOrg);
  if (c.cptyLe) out.set('cptyLe', c.cptyLe);
  if (c.externalTransactionId) out.set('externalTransactionId', c.externalTransactionId);
  if (c.provider) out.set('provider', c.provider);
  if (c.exact) out.set('exact', 'true');
  if (c.currency.length > 0) out.set('currency', c.currency.join(','));
  if (c.fromDate) out.set('fromDate', c.fromDate);
  if (c.toDate) out.set('toDate', c.toDate);
  return out;
}

const NO_CONDITIONS: Conditions = {
  cptyOrg: '',
  cptyLe: '',
  externalTransactionId: '',
  provider: '',
  exact: false,
  currency: [],
  fromDate: '',
  toDate: '',
};

/**
 * History Events: the deposits and withdrawals Integral holds for our customers, read from the
 * API's own table. Filters (organisation and legal entity by "contains", currency from what is
 * stored, a day range counted in the chosen time zone), Update, Export CSV, and a UTC / AU switch
 * for every time on the page.
 *
 * Opening the page asks the API to read new events from Integral only if the last successful read
 * is over 60 minutes old; the answer decides, not this page.
 */
export function HistoryEventsPage() {
  const t = useT();
  const queryClient = useQueryClient();

  const [tz, setTzState] = useState<DisplayTz>(storedTz);
  const setTz = (next: DisplayTz) => {
    safeStorage.set(TZ_KEY, next);
    setTzState(next);
  };
  // A link (a customer's balance) opens the page already filtered; the address is read once.
  const [params, setParams] = useSearchParams();
  /** What the filter fields hold. Nothing is searched until Apply, or Enter in a field. */
  const [draft, setDraft] = useState<Conditions>(() => ({
    ...NO_CONDITIONS,
    cptyOrg: params.get('cptyOrg') ?? '',
    cptyLe: params.get('cptyLe') ?? '',
    externalTransactionId: params.get('externalTransactionId') ?? '',
    provider: params.get('provider') ?? '',
    exact: params.get('exact') === 'true',
    currency: (params.get('currency') ?? '')
      .split(',')
      .map((c) => c.trim())
      .filter((c) => c !== ''),
    fromDate: params.get('fromDate') ?? '',
    toDate: params.get('toDate') ?? '',
  }));
  /** What the list shows: the draft as it was at the last Apply. */
  const [applied, setApplied] = useState<Conditions>(draft);

  /**
   * The address follows what is applied, not what a link first said: Clear all empties it, and a
   * reload shows the search that was on screen. `replace`, so Apply does not fill the back button.
   * The comparison keeps it from navigating to an address it is already on.
   */
  useEffect(() => {
    const next = searchParamsOf(applied);
    if (next.toString() !== params.toString()) setParams(next, { replace: true });
  }, [applied, params, setParams]);
  const edit = (change: Partial<Conditions>) => setDraft((d) => ({ ...d, ...change }));
  /** Typing in either box is a search again, not the exact account a link asked for. */
  const editText = (change: Pick<Partial<Conditions>, 'cptyOrg' | 'cptyLe'>) =>
    edit({ ...change, exact: false, provider: '' });
  /** The card that says which account is shown; it goes by itself, the filter stays. */
  const [noticeOpen, setNoticeOpen] = useState(true);
  const closeNotice = useCallback(() => setNoticeOpen(false), []);
  /** The cards about what the buttons did. Each one goes by itself, and can be closed. */
  /** The event whose panel is open. */
  const [openEvent, setOpenEvent] = useState<HistoryEvent | null>(null);
  const closeEvent = useCallback(() => setOpenEvent(null), []);
  const [notices, setNotices] = useState<readonly Notice[]>([]);
  const nextNoticeId = useRef(0);
  const notify = useCallback((body: NoticeBody) => {
    setNotices((list) => [...list, { ...body, id: nextNoticeId.current++ }]);
  }, []);
  const dismissNotice = useCallback((id: number) => {
    setNotices((list) => list.filter((n) => n.id !== id));
  }, []);

  const filters: HistoryEventFilters = { ...applied, tz };
  /** Judged on the draft: an impossible range cannot be applied. */
  const rangeInvalid =
    draft.fromDate !== '' && draft.toDate !== '' && draft.toDate < draft.fromDate;
  const paging = usePaging(JSON.stringify(filters));

  const query = useQuery({
    queryKey: ['history-events', filters, paging.offset],
    queryFn: () => listHistoryEvents(filters, paging.offset),
  });
  const currencies = useQuery({ queryKey: ['history-currencies'], queryFn: listHistoryCurrencies });

  const refreshed = () => {
    void queryClient.invalidateQueries({ queryKey: ['history-events'] });
    void queryClient.invalidateQueries({ queryKey: ['history-currencies'] });
  };

  /** Searches with what the fields hold. The same conditions again read the list again. */
  const apply = (e?: FormEvent) => {
    e?.preventDefault();
    if (rangeInvalid) return;
    if (JSON.stringify(draft) === JSON.stringify(applied)) void query.refetch();
    else setApplied(draft);
  };
  /** Empties every condition and reads the page again (the stored events: nothing is asked of Integral). */
  const clearAll = () => {
    setDraft(NO_CONDITIONS);
    setApplied(NO_CONDITIONS);
    refreshed();
  };
  /** The card's own button: drop the exact account at once, leave the other conditions. */
  const clearAccount = () => {
    const open = { cptyOrg: '', cptyLe: '', provider: '', exact: false };
    setDraft((d) => ({ ...d, ...open }));
    setApplied((a) => ({ ...a, ...open }));
  };

  /** The page-open check: the API says whether anything was due, and the list is read again if so. */
  const auto = useMutation({
    mutationFn: refreshHistoryEventsIfStale,
    onSuccess: (r) => {
      if (!r.refreshed) return;
      refreshed();
      // Said only when something came of it: new events, a first full read, or accounts that failed.
      const sum = r.summary;
      if (sum && (sum.inserted > 0 || sum.backfilled > 0 || sum.failures.length > 0)) {
        notify({ kind: 'result', summary: sum });
      }
    },
  });
  const { mutate: checkIfStale } = auto;
  const checked = useRef(false);
  useEffect(() => {
    if (checked.current) return;
    checked.current = true;
    checkIfStale();
  }, [checkIfStale]);

  const update = useMutation({
    mutationFn: (m: UpdateMode) => refreshHistoryEvents(m),
    onSuccess: (r) => {
      refreshed();
      notify({ kind: 'result', summary: r.summary });
    },
    onError: (e) =>
      notify({
        kind: 'update-failed',
        message: errorText(e),
        requestId: isApiError(e) ? e.requestId : null,
      }),
  });
  const exportCsv = useMutation({
    mutationFn: () => exportHistoryEventsCsv(filters),
    onError: (e) => notify({ kind: 'export-failed', message: errorText(e) }),
  });

  const rows = query.data?.rows ?? [];
  const label = zoneLabel(tz);

  /** What the table shows; the rest of an event is in the panel a click on its row opens. */
  const columns = useMemo<readonly Column<HistoryEvent>[]>(
    () => [
      {
        id: 'transactionId',
        header: COPY.cols.transactionId,
        cell: (e) => e.transactionId,
        mono: true,
      },
      {
        id: 'type',
        header: COPY.cols.type,
        cell: (e) => t(e.eventType === 'Deposit' ? COPY.deposit : COPY.withdraw),
      },
      { id: 'cptyOrg', header: COPY.cols.cptyOrg, cell: (e) => e.cptyOrg, mono: true },
      { id: 'cptyLe', header: COPY.cols.cptyLe, cell: (e) => e.cptyLe, mono: true },
      { id: 'currency', header: COPY.cols.currency, cell: (e) => e.currency, mono: true },
      { id: 'amount', header: COPY.cols.amount, cell: (e) => e.amount, align: 'end', mono: true },
      { id: 'user', header: COPY.cols.user, cell: (e) => e.user ?? '–' },
      {
        id: 'source',
        header: COPY.cols.source,
        cell: (e) => <SourceBadge event={e} />,
      },
    ],
    [t],
  );

  const lastRefreshedAt = query.data?.lastRefreshedAt ?? null;
  /** The count and when the table was last read from Integral; the whole text is its tooltip. */
  const metaText = `${rows.length} ${t(COPY.shown)} · ${
    lastRefreshedAt
      ? `${t(COPY.lastRefreshed)}: ${formatTime(lastRefreshedAt, tz)}`
      : t(COPY.neverRefreshed)
  }`;

  return (
    <div className="page">
      <PageHead
        title={COPY.title}
        lead={COPY.lead}
        actions={
          <>
            <SplitButton
              label={t(update.isPending ? COPY.updating : COPY.update)}
              menuLabel={t(COPY.updateMenu)}
              disabled={update.isPending}
              onClick={() => update.mutate('update')}
              items={[
                {
                  key: 'update',
                  label: t(COPY.update),
                  hint: t(COPY.modeUpdateHint),
                  onSelect: () => update.mutate('update'),
                },
                {
                  key: 'full',
                  label: t(COPY.fullUpdate),
                  hint: t(COPY.modeFullHint),
                  onSelect: () => update.mutate('full'),
                },
              ]}
            />
            <button
              type="button"
              className="btn"
              disabled={exportCsv.isPending}
              onClick={() => exportCsv.mutate()}
            >
              {t(exportCsv.isPending ? COPY.exporting : COPY.export)}
            </button>
            <div className="field" role="group" aria-label={t(COPY.zone)} title={t(COPY.zone)}>
              <span className="tz-label" aria-hidden="true">
                TZ
              </span>
              {ZONES.map(([zone, name]) => (
                <button
                  key={zone}
                  type="button"
                  className={`btn${tz === zone ? ' primary' : ''}`}
                  aria-pressed={tz === zone}
                  onClick={() => setTz(zone)}
                >
                  {name}
                </button>
              ))}
            </div>
          </>
        }
      />

      <SideNoticeStack>
        {auto.isPending ? (
          <SideNotice title="Integral" closeLabel={t(COPY.close)} persist>
            <span>{t(COPY.checking)}</span>
          </SideNotice>
        ) : null}
        {update.isPending && update.variables === 'full' ? (
          <SideNotice title="Integral" closeLabel={t(COPY.close)} persist>
            <span>{t(COPY.fullPending)}</span>
          </SideNotice>
        ) : null}
        {notices.map((n) => {
          const close = () => dismissNotice(n.id);
          if (n.kind === 'result') {
            return (
              <SideNotice
                key={n.id}
                tone={n.summary.failures.length > 0 ? 'warn' : 'info'}
                title={t(COPY.updated)}
                closeLabel={t(COPY.close)}
                onDismiss={close}
              >
                <span>
                  <SummaryLine summary={n.summary} />
                </span>
                {n.summary.failures.length > 0 ? (
                  <>
                    <span>{t(COPY.failedFor)}</span>
                    {n.summary.failures.map((f) => (
                      <span key={`${f.cptyOrg}/${f.cptyAccount}`} className="mono">
                        {f.cptyOrg}/{f.cptyAccount} ({f.reason})
                      </span>
                    ))}
                  </>
                ) : null}
              </SideNotice>
            );
          }
          return (
            <SideNotice
              key={n.id}
              tone="error"
              title={t(n.kind === 'update-failed' ? COPY.updateFailed : COPY.exportFailed)}
              closeLabel={t(COPY.close)}
              onDismiss={close}
            >
              <span>{n.message}</span>
              {n.kind === 'update-failed' && n.requestId ? (
                <span className="mono">{n.requestId}</span>
              ) : null}
            </SideNotice>
          );
        })}
        {applied.exact && noticeOpen ? (
          <SideNotice title={t(COPY.account)} closeLabel={t(COPY.close)} onDismiss={closeNotice}>
            <span className="mono">
              {applied.provider ? `${applied.provider} / ` : ''}
              {applied.cptyOrg} / {applied.cptyLe}
            </span>
            <span>{t(COPY.accountExact)}</span>
            <button type="button" className="btn" onClick={clearAccount}>
              {t(COPY.clearAccount)}
            </button>
          </SideNotice>
        ) : null}
      </SideNoticeStack>
      {rangeInvalid ? (
        <div className="callout" role="alert">
          <span>{t(COPY.rangeInvalid)}</span>
        </div>
      ) : null}

      <ListNotice
        error={query.error}
        notWired={false}
        onRetry={() => {
          void query.refetch();
        }}
      />

      <section className="board" aria-label={t(COPY.title)}>
        <form className="filters stacked" role="search" onSubmit={apply} noValidate>
          <div className="filter-row">
            <div className="field">
              <label htmlFor="he-org">{t(COPY.cptyOrg)}</label>
              <input
                id="he-org"
                type="search"
                value={draft.cptyOrg}
                placeholder={t(COPY.searchPh)}
                onChange={(e) => editText({ cptyOrg: e.target.value })}
              />
            </div>
            <div className="field">
              <label htmlFor="he-le">{t(COPY.cptyLe)}</label>
              <input
                id="he-le"
                type="search"
                value={draft.cptyLe}
                placeholder={t(COPY.searchPh)}
                onChange={(e) => editText({ cptyLe: e.target.value })}
              />
            </div>
            <div className="field">
              <label htmlFor="he-ext">{t(COPY.cols.external)}</label>
              <input
                id="he-ext"
                type="search"
                value={draft.externalTransactionId}
                placeholder={t(COPY.searchPh)}
                onChange={(e) => edit({ externalTransactionId: e.target.value })}
              />
            </div>
            <div className="field">
              <label htmlFor="he-ccy">{t(COPY.currency)}</label>
              <MultiSelect
                id="he-ccy"
                options={currencies.data ?? []}
                value={draft.currency}
                onChange={(v) => edit({ currency: [...v] })}
                allLabel={t(COPY.all)}
                clearLabel={t(COPY.clearCurrencies)}
                countLabel={(n) => `${n} ${t(COPY.currenciesChosen)}`}
              />
            </div>
          </div>
          <div className="filter-row">
            <div className="field">
              <label htmlFor="he-from">
                {t(COPY.fromDate)} ({label})
              </label>
              <input
                id="he-from"
                type="date"
                value={draft.fromDate}
                onChange={(e) => edit({ fromDate: e.target.value })}
              />
            </div>
            <div className="field">
              <label htmlFor="he-to">
                {t(COPY.toDate)} ({label})
              </label>
              <input
                id="he-to"
                type="date"
                value={draft.toDate}
                onChange={(e) => edit({ toDate: e.target.value })}
              />
            </div>
            <button type="submit" className="btn primary" disabled={rangeInvalid}>
              {t(COPY.apply)}
            </button>
            <button type="button" className="btn" onClick={clearAll}>
              {t(COPY.clearAll)}
            </button>
            <span className="meta" title={metaText}>
              {metaText}
            </span>
          </div>
        </form>

        <DataTable
          rows={rows}
          columns={columns}
          empty={query.isError ? COPY.emptyFailed : COPY.empty}
          onRowClick={setOpenEvent}
          isSelected={(e) => e.transactionId === openEvent?.transactionId}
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
        open={openEvent !== null}
        title={openEvent ? openEvent.transactionId : COPY.detail}
        mono
        onClose={closeEvent}
        sub={openEvent ? <SourceBadge event={openEvent} /> : null}
      >
        {openEvent ? <EventDetail event={openEvent} tz={tz} /> : null}
      </Drawer>
    </div>
  );
}
