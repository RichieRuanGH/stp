import type { Bilingual } from '@stp/shared';
import { customerLabel } from '../lib/customer-label';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { listCustomers } from '../api/customers';
import type { WhitelistEntry, WhitelistEntryKind } from '../api/types';
import { listWhitelist, whitelistFacets } from '../api/whitelist';
import { useT } from '../app/lang-state';
import { FormField } from './FormField';

const COPY = {
  label: { en: 'Sender account', zh: '付款账户' },
  choose: { en: 'Choose from the whitelist…', zh: '从白名单中选择…' },
  filterHead: { en: 'Narrow the list (optional)', zh: '筛选条件（可选）' },
  choiceHead: { en: 'Choose the sender account', zh: '选择付款账户' },
  searchL: { en: 'Search', zh: '搜索' },
  search: { en: 'Search by name, customer or account holder', zh: '按名称、客户或户名搜索' },
  customer: { en: 'Customer', zh: '客户' },
  currency: { en: 'Currency', zh: '币种' },
  institution: { en: 'Institution code', zh: '机构号' },
  network: { en: 'Network', zh: '网络' },
  all: { en: 'All', zh: '全部' },
  shown: { en: 'shown', zh: '条' },
  of: { en: 'of', zh: '/' },
  narrow: { en: 'Narrow the search to see the rest.', zh: '请缩小范围以查看其余条目。' },
  none: {
    en: 'No active whitelist entry matches. Add the account on the Whitelist page first.',
    zh: '没有符合条件的启用白名单条目。请先在白名单页添加该账户。',
  },
  failed: { en: 'The whitelist could not be loaded.', zh: '白名单加载失败。' },
  selected: { en: 'Selected', zh: '已选择' },
} as const satisfies Record<string, Bilingual>;

/** The most entries the dropdown lists at once. More than that is a search to narrow, not a list. */
const LIMIT = 50;

/** Waits for typing to pause before it becomes a request. */
function useDebounced<T>(value: T, ms: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return debounced;
}

/** One line for an entry in the dropdown: enough to tell it from its neighbours, never the whole account. */
function describe(e: WhitelistEntry): string {
  const where =
    e.entryType === 'BANK'
      ? [e.institutionCode, e.accountNumber].filter(Boolean).join(' ')
      : [e.network, e.address, e.tag].filter(Boolean).join(' ');
  return [
    e.label,
    e.customerName ? customerLabel(e.customerName, e.customerId) : '',
    where,
    e.currency,
  ]
    .filter(Boolean)
    .join(' · ');
}

/**
 * Chooses the sender's account from the whitelist, in place of typing it.
 *
 * A dropdown of the ACTIVE entries of one kind, with a search box and filters in front of it so a
 * long whitelist stays usable: a fuzzy search on the entry's name, its customer and its account
 * holder, and dropdowns for the customer, the currency and — for a bank — the institution code, or
 * — for crypto — the network. The filters offer only values that exist.
 *
 * The account numbers and addresses are shown in full (since 2026-10-15), so two accounts are not
 * mistaken for each other; one line per entry, so an account held in several assets appears once
 * per asset. The search does not look inside them. The API fills the sender in from the entry's id.
 */
export function WhitelistPicker({
  id,
  kind,
  value,
  onChange,
  error,
}: {
  readonly id: string;
  readonly kind: WhitelistEntryKind;
  /** The chosen entry's id, or '' for none. */
  readonly value: string;
  readonly onChange: (entry: WhitelistEntry | null) => void;
  readonly error?: string | undefined;
}) {
  const t = useT();
  const [search, setSearch] = useState('');
  const [customerId, setCustomerId] = useState('');
  const [currency, setCurrency] = useState('');
  const [place, setPlace] = useState('');
  /** The entry chosen, kept apart from the results so changing a filter does not unselect it. */
  const [chosen, setChosen] = useState<WhitelistEntry | null>(null);

  const q = useDebounced(search.trim(), 250);

  const facets = useQuery({
    queryKey: ['whitelist-facets', kind],
    queryFn: () => whitelistFacets(kind),
  });
  const customers = useQuery({
    queryKey: ['customers', 'options'],
    queryFn: () => listCustomers({ search: '', status: '', limit: 100 }),
  });
  const entries = useQuery({
    queryKey: ['whitelist-picker', kind, q, customerId, currency, place],
    queryFn: () =>
      listWhitelist({
        kind,
        status: 'ACTIVE',
        search: q,
        ...(customerId ? { customerId } : {}),
        ...(currency ? { currency } : {}),
        ...(place ? (kind === 'BANK' ? { institutionCode: place } : { network: place }) : {}),
      }),
  });

  const rows = entries.data?.rows ?? [];
  const total = entries.data?.total ?? 0;
  // The chosen entry stays in the list even when the filters no longer include it.
  const options =
    chosen && !rows.some((r) => r.entryId === chosen.entryId) ? [chosen, ...rows] : rows;

  const places =
    kind === 'BANK' ? (facets.data?.institutionCodes ?? []) : (facets.data?.networks ?? []);

  return (
    <FormField label={COPY.label} htmlFor={id} required error={error}>
      <div className="picker">
        {/* Filters: they only narrow the list below. Quiet, tinted, each with a visible label. */}
        <div className="pickfilters" role="group" aria-label={t(COPY.filterHead)}>
          <span className="pickhead">{t(COPY.filterHead)}</span>
          <div className="pickrow">
            <label className="pickf grow">
              <span>{t(COPY.searchL)}</span>
              <input
                type="search"
                aria-label={t(COPY.search)}
                placeholder={t(COPY.search)}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </label>
            <label className="pickf">
              <span>{t(COPY.customer)}</span>
              <select
                aria-label={t(COPY.customer)}
                value={customerId}
                onChange={(e) => setCustomerId(e.target.value)}
              >
                <option value="">{t(COPY.all)}</option>
                {(customers.data?.rows ?? []).map((c) => (
                  <option key={c.customerId} value={c.customerId}>
                    {customerLabel(c.name, c.customerId)}
                  </option>
                ))}
              </select>
            </label>
            <label className="pickf">
              <span>{t(COPY.currency)}</span>
              <select
                aria-label={t(COPY.currency)}
                value={currency}
                onChange={(e) => setCurrency(e.target.value)}
              >
                <option value="">{t(COPY.all)}</option>
                {(facets.data?.currencies ?? []).map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </label>
            <label className="pickf">
              <span>{t(kind === 'BANK' ? COPY.institution : COPY.network)}</span>
              <select
                aria-label={t(kind === 'BANK' ? COPY.institution : COPY.network)}
                value={place}
                onChange={(e) => setPlace(e.target.value)}
              >
                <option value="">{t(COPY.all)}</option>
                {places.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>
            </label>
          </div>
        </div>

        {/* The choice itself: the one control that sets the sender account. Framed and larger. */}
        <div className="pickchoice">
          <span className="pickhead strong">{t(COPY.choiceHead)}</span>
          <select
            id={id}
            value={value}
            onChange={(e) => {
              const picked = options.find((o) => o.entryId === e.target.value) ?? null;
              setChosen(picked);
              onChange(picked);
            }}
          >
            <option value="">{t(COPY.choose)}</option>
            {options.map((o) => (
              <option key={o.entryId} value={o.entryId}>
                {describe(o)}
              </option>
            ))}
          </select>

          {entries.isError ? (
            <span className="err" role="alert">
              {t(COPY.failed)}
            </span>
          ) : rows.length === 0 && !entries.isPending ? (
            <span className="hint">{t(COPY.none)}</span>
          ) : (
            <span className="hint">
              {Math.min(rows.length, LIMIT)} {t(COPY.of)} {total} {t(COPY.shown)}
              {total > rows.length ? ` · ${t(COPY.narrow)}` : ''}
            </span>
          )}
        </div>
      </div>
    </FormField>
  );
}
