import { useState } from 'react';
import { isApiError } from '../../api/errors';
import type { Withdrawal } from '../../api/types';
import { resolveWithdrawal } from '../../api/withdrawals';
import { useT } from '../../app/lang-state';

const COPY = {
  head: { en: 'Close this withdrawal', zh: '对这笔出金结案' },
  lead: {
    en: 'The outcome of this debit was not known. Check Integral for the external transaction ID, then say what you found. Nothing is sent to RooRooEx. The held amount is released either way, and this withdrawal is never sent again.',
    zh: '这笔扣款的结果未知。请到 Integral 按外部交易号核实，再如实选择。不会向 RooRooEx 发送任何请求。无论哪种结果都会释放占用金额，且这笔出金不会被再次发送。',
  },
  debited: { en: 'Confirmed debited', zh: '确认已扣款' },
  notDebited: { en: 'Confirmed not debited', zh: '确认未扣款' },
  note: { en: 'What you checked', zh: '核实内容' },
  noteHint: {
    en: 'At least five characters, for example the Integral transaction ID and when you looked.',
    zh: '至少 5 个字符，例如 Integral 的交易号和核实时间。',
  },
  noteShort: { en: 'Write at least five characters', zh: '请至少填写 5 个字符' },
  rooId: { en: 'RooRooEx transaction ID (optional)', zh: 'RooRooEx 交易号（可选）' },
  submit: { en: 'Close withdrawal', zh: '结案' },
  working: { en: 'Working…', zh: '处理中…' },
  already: {
    en: 'Someone else has already closed this withdrawal.',
    zh: '该出金已被他人结案。',
  },
  failed: { en: 'Could not close it:', zh: '结案失败：' },
} as const;

/** Closes a NEEDS_REVIEW withdrawal after the operator has checked Integral. */
export function ResolveWithdrawalForm({
  withdrawal,
  onResolved,
}: {
  readonly withdrawal: Withdrawal;
  readonly onResolved: (w: Withdrawal) => void;
}) {
  const t = useT();
  const [outcome, setOutcome] = useState<'DEBITED' | 'NOT_DEBITED' | null>(null);
  const [note, setNote] = useState('');
  const [rooId, setRooId] = useState('');
  const [short, setShort] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);

  const submit = async () => {
    if (!outcome) return;
    if (note.trim().length < 5) {
      setShort(true);
      return;
    }
    setShort(false);
    setError(null);
    setWorking(true);
    try {
      const done = await resolveWithdrawal(withdrawal.withdrawalId, {
        outcome,
        note: note.trim(),
        ...(outcome === 'DEBITED' && rooId.trim() ? { roorooTransactionId: rooId.trim() } : {}),
      });
      onResolved(done);
    } catch (e) {
      setError(
        isApiError(e, 'ALREADY_RESOLVED')
          ? t(COPY.already)
          : `${t(COPY.failed)} ${e instanceof Error ? e.message : ''}`,
      );
    } finally {
      setWorking(false);
    }
  };

  return (
    <form
      className="form"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <h3 className="ptitle">{t(COPY.head)}</h3>
      <div className="callout" role="note">
        <span>{t(COPY.lead)}</span>
      </div>
      <div className="seg" role="radiogroup" aria-label={t(COPY.head)}>
        <button
          type="button"
          role="radio"
          aria-checked={outcome === 'DEBITED'}
          onClick={() => setOutcome('DEBITED')}
        >
          {t(COPY.debited)}
        </button>
        <button
          type="button"
          role="radio"
          aria-checked={outcome === 'NOT_DEBITED'}
          onClick={() => setOutcome('NOT_DEBITED')}
        >
          {t(COPY.notDebited)}
        </button>
      </div>
      <div className="fg">
        <label htmlFor="resolve-note">{t(COPY.note)}</label>
        <textarea
          id="resolve-note"
          rows={2}
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
        {short ? (
          <span className="err" role="alert">
            {t(COPY.noteShort)}
          </span>
        ) : (
          <span className="hint">{t(COPY.noteHint)}</span>
        )}
      </div>
      {outcome === 'DEBITED' ? (
        <div className="fg">
          <label htmlFor="resolve-roo">{t(COPY.rooId)}</label>
          <input
            id="resolve-roo"
            className="mono"
            value={rooId}
            onChange={(e) => setRooId(e.target.value)}
          />
        </div>
      ) : null}
      {error ? (
        <span className="err" role="alert">
          {error}
        </span>
      ) : null}
      <div className="btnrow">
        <button type="submit" className="btn primary" disabled={!outcome || working}>
          {t(working ? COPY.working : COPY.submit)}
        </button>
      </div>
    </form>
  );
}
