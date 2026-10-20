import { useState } from 'react';
import type { AccountUser } from '../../api/whitelist';
import { useT } from '../../app/lang-state';
import { shortId } from '../../lib/customer-label';

const COPY = {
  title: { en: 'This account is already used by another customer', zh: '该账户已被其他客户使用' },
  lead: {
    en: 'Adding it anyway means a deposit from this account matches more than one customer, and goes to Waiting Confirm for a person to choose. Confirm that this is intended and say why. Your name, the other customers and the reason are written to the audit log.',
    zh: '仍然添加，则来自该账户的入金会同时匹配多个客户，进入待确认队列由人工选择。请确认这是有意为之并填写原因。你的姓名、其他客户和原因都会记入审计日志。',
  },
  reason: { en: 'Why this account is shared', zh: '为什么共用该账户' },
  confirm: { en: 'Confirm and add anyway', zh: '确认并仍然添加' },
  cancel: { en: 'Cancel', zh: '取消' },
  working: { en: 'Working…', zh: '处理中…' },
} as const;

/**
 * Asked when the account being added is already on another customer's whitelist: who uses it,
 * and a reason from the person who is sure. Nothing is added until they confirm.
 */
export function SharedAccountConfirm({
  others,
  pending,
  onConfirm,
  onCancel,
}: {
  readonly others: readonly AccountUser[];
  readonly pending: boolean;
  readonly onConfirm: (reason: string) => void;
  readonly onCancel: () => void;
}) {
  const t = useT();
  const [reason, setReason] = useState('');
  return (
    <div className="callout" role="alertdialog" aria-label={t(COPY.title)}>
      <b>{t(COPY.title)}</b>
      <ul style={{ margin: '4px 0', paddingLeft: 18 }}>
        {others.map((o) => (
          <li key={o.customerId}>
            <b>{o.customerName}</b> <span className="mono">{shortId(o.customerId)}</span> ·{' '}
            {o.customerStatus.toLowerCase()} · {o.label}
          </li>
        ))}
      </ul>
      <span>{t(COPY.lead)}</span>
      <label htmlFor="shared-reason">
        <b>{t(COPY.reason)}</b>
      </label>
      <input
        id="shared-reason"
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        style={{ width: '100%' }}
      />
      <span className="btnrow">
        <button
          type="button"
          className="btn warnb"
          disabled={pending || !reason.trim()}
          onClick={() => onConfirm(reason.trim())}
        >
          {t(pending ? COPY.working : COPY.confirm)}
        </button>
        <button type="button" className="btn" disabled={pending} onClick={onCancel}>
          {t(COPY.cancel)}
        </button>
      </span>
    </div>
  );
}
