import type { Bilingual } from '@stp/shared';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { listCustomers } from '../../api/customers';
import type { EntryLock } from '../../api/types';
import { useT } from '../../app/lang-state';
import { FormField } from '../../components/FormField';
import { customerLabel } from '../../lib/customer-label';

const COPY = {
  label: { en: 'Customer', zh: '客户' },
  search: { en: 'Search by name', zh: '按名称搜索' },
  choose: { en: 'Choose a customer…', zh: '选择客户…' },
  inUse: { en: 'is entering', zh: '正在录入' },
  noAccount: { en: 'no RooRooEx account', zh: '没有 RooRooEx 账户' },
  failed: { en: 'The customers could not be loaded.', zh: '客户加载失败。' },
  none: { en: 'No active customer matches.', zh: '没有符合条件的启用客户。' },
  heldHead: { en: 'Being entered by someone else', zh: '正在被其他人录入' },
  unlock: { en: 'Unlock and enter', zh: '解除锁定并录入' },
  sure: {
    en: 'will no longer be able to save what they are filling in, and you will start entering for this customer. Continue?',
    zh: '将无法保存正在填写的内容，由你开始录入该客户。继续吗？',
  },
  since: { en: 'started', zh: '开始于' },
  renewed: { en: 'last active', zh: '最近活动' },
  yes: { en: 'Unlock and enter', zh: '解除并录入' },
  cancel: { en: 'Cancel', zh: '取消' },
} as const satisfies Record<string, Bilingual>;

function useDebounced<T>(value: T, ms: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return debounced;
}

const timeOf = (iso: string) =>
  new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });

/**
 * Chooses the customer to withdraw from: the ACTIVE ones, by name.
 *
 * A customer someone else is entering for cannot be chosen; they are listed below the choice with
 * who it is and when they were last active, and a button that takes the lock over after a
 * confirmation that says what the other person loses.
 */
export function CustomerPicker({
  id,
  value,
  locks,
  onPick,
  onTakeOver,
  error,
}: {
  readonly id: string;
  /** The chosen customer's id, or '' for none. */
  readonly value: string;
  /** Customers someone else is entering for. */
  readonly locks: readonly EntryLock[];
  readonly onPick: (customerId: string, name: string) => void;
  readonly onTakeOver: (customerId: string, name: string) => void;
  readonly error?: string | undefined;
}) {
  const t = useT();
  const [search, setSearch] = useState('');
  const [asking, setAsking] = useState<string | null>(null);
  const q = useDebounced(search.trim(), 250);

  const customers = useQuery({
    queryKey: ['customers', 'withdrawal-picker', q],
    queryFn: () => listCustomers({ search: q, status: 'ACTIVE', limit: 50 }),
  });
  const rows = customers.data?.rows ?? [];
  const lockOf = (customerId: string) => locks.find((l) => l.customerId === customerId);
  const held = rows.filter((c) => lockOf(c.customerId));

  return (
    <FormField label={COPY.label} htmlFor={id} required error={error}>
      <div className="picker">
        <div className="pickfilters">
          <div className="pickrow">
            <label className="pickf grow">
              <span>{t(COPY.search)}</span>
              <input
                type="search"
                aria-label={t(COPY.search)}
                placeholder={t(COPY.search)}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </label>
          </div>
        </div>
        <div className="pickchoice">
          <select
            id={id}
            value={value}
            onChange={(e) => {
              const picked = rows.find((c) => c.customerId === e.target.value);
              if (picked) onPick(picked.customerId, picked.name);
            }}
          >
            <option value="">{t(COPY.choose)}</option>
            {rows.map((c) => {
              const lock = lockOf(c.customerId);
              const noAccount = c.ledgerCptyAccount === null;
              return (
                <option
                  key={c.customerId}
                  value={c.customerId}
                  disabled={Boolean(lock) || noAccount}
                >
                  {customerLabel(c.name, c.customerId)}
                  {lock ? ` — ${lock.heldByName} ${t(COPY.inUse)}` : ''}
                  {noAccount ? ` — ${t(COPY.noAccount)}` : ''}
                </option>
              );
            })}
          </select>
          {customers.isError ? (
            <span className="err" role="alert">
              {t(COPY.failed)}
            </span>
          ) : rows.length === 0 && !customers.isPending ? (
            <span className="hint">{t(COPY.none)}</span>
          ) : null}
        </div>

        {held.length > 0 ? (
          <div className="pickfilters" role="group" aria-label={t(COPY.heldHead)}>
            <span className="pickhead">{t(COPY.heldHead)}</span>
            {held.map((c) => {
              const lock = lockOf(c.customerId);
              if (!lock) return null;
              return (
                <div key={c.customerId} className="pickrow" data-testid={`held-${c.customerId}`}>
                  <span>
                    <b>{customerLabel(c.name, c.customerId)}</b> · {lock.heldByName} ·{' '}
                    {t(COPY.since)} {timeOf(lock.acquiredAt)} · {t(COPY.renewed)}{' '}
                    {timeOf(lock.renewedAt)}
                  </span>
                  {asking === c.customerId ? (
                    <span className="callout warn" role="alertdialog">
                      <span>
                        {lock.heldByName} {t(COPY.sure)}
                      </span>
                      <span className="btnrow">
                        <button
                          type="button"
                          className="btn warnb"
                          onClick={() => {
                            setAsking(null);
                            onTakeOver(c.customerId, c.name);
                          }}
                        >
                          {t(COPY.yes)}
                        </button>
                        <button type="button" className="btn" onClick={() => setAsking(null)}>
                          {t(COPY.cancel)}
                        </button>
                      </span>
                    </span>
                  ) : (
                    <button type="button" className="btn" onClick={() => setAsking(c.customerId)}>
                      {t(COPY.unlock)}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        ) : null}
      </div>
    </FormField>
  );
}
