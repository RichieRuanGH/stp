import type { Bilingual } from '@stp/shared';
import { useState } from 'react';
import { useT } from '../app/lang-state';
import { FormField } from './FormField';

const COPY = {
  cancel: { en: 'Cancel', zh: '取消' },
  reason: { en: 'Reason', zh: '原因' },
  optional: { en: '(optional)', zh: '（可选）' },
  working: { en: 'Working…', zh: '处理中…' },
} as const;

export type Tone = 'neutral' | 'primary' | 'warn' | 'danger';

const CLASS: Record<Tone, string> = {
  neutral: 'btn',
  primary: 'btn primary',
  warn: 'btn warnb',
  danger: 'btn dangerb',
};

let counter = 0;

/**
 * A button that asks for a reason before it does anything.
 *
 * For changes that are explained to the next person to read the log — or to the second person who
 * has to approve them. One click opens the box, a second sends it; Cancel puts everything back. The
 * page owns the request and says when it is done, which closes the box.
 */
export function ReasonAction({
  label,
  hint,
  tone = 'neutral',
  required = true,
  pending = false,
  onSubmit,
}: {
  readonly label: Bilingual;
  /** What will happen, said before it does. */
  readonly hint?: Bilingual | undefined;
  readonly tone?: Tone;
  readonly required?: boolean;
  readonly pending?: boolean;
  /** Resolves when done; the box closes. A rejection keeps it open for the page to explain. */
  readonly onSubmit: (reason: string) => Promise<unknown>;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [id] = useState(() => `reason-${(counter += 1)}`);

  if (!open) {
    return (
      <div className="fg">
        <button type="button" className={CLASS[tone]} onClick={() => setOpen(true)}>
          {t(label)}
        </button>
        {hint ? <span className="fhint">{t(hint)}</span> : null}
      </div>
    );
  }
  return (
    <div className="sec">
      <h4>{t(label)}</h4>
      {hint ? <p className="note">{t(hint)}</p> : null}
      <FormField label={COPY.reason} htmlFor={id} required={required}>
        <textarea id={id} rows={2} value={reason} onChange={(e) => setReason(e.target.value)} />
      </FormField>
      <div className="btnrow">
        <button
          type="button"
          className={CLASS[tone === 'neutral' ? 'primary' : tone]}
          disabled={pending || (required && !reason.trim())}
          onClick={() => {
            onSubmit(reason.trim())
              .then(() => {
                setOpen(false);
                setReason('');
              })
              .catch(() => undefined);
          }}
        >
          {t(pending ? COPY.working : label)}
        </button>
        <button type="button" className="btn" disabled={pending} onClick={() => setOpen(false)}>
          {t(COPY.cancel)}
        </button>
      </div>
    </div>
  );
}
