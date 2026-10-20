import type { Bilingual } from '@stp/shared';
import { useState } from 'react';
import { useT } from '../app/lang-state';
import type { Tone } from './ReasonAction';

const COPY = {
  sure: { en: 'Are you sure?', zh: '确定吗？' },
  yes: { en: 'Yes', zh: '确定' },
  cancel: { en: 'Cancel', zh: '取消' },
  working: { en: 'Working…', zh: '处理中…' },
} as const;

const CLASS: Record<Tone, string> = {
  neutral: 'btn',
  primary: 'btn primary',
  warn: 'btn warnb',
  danger: 'btn dangerb',
};

/** A button that needs a second click, for changes that are immediate and not easily undone. */
export function ConfirmButton({
  label,
  question,
  tone = 'danger',
  pending = false,
  onConfirm,
}: {
  readonly label: Bilingual;
  /** What will happen, in a sentence. Shown in place of the generic "Are you sure?". */
  readonly question?: Bilingual | undefined;
  readonly tone?: Tone;
  readonly pending?: boolean;
  readonly onConfirm: () => void;
}) {
  const t = useT();
  const [asking, setAsking] = useState(false);
  if (!asking) {
    return (
      <button type="button" className={CLASS[tone]} onClick={() => setAsking(true)}>
        {t(label)}
      </button>
    );
  }
  return (
    <div className="callout" role="alertdialog" aria-label={t(label)}>
      <span>{t(question ?? COPY.sure)}</span>
      <span className="btnrow" style={{ marginTop: 8 }}>
        <button
          type="button"
          className={CLASS[tone]}
          disabled={pending}
          onClick={() => {
            onConfirm();
            setAsking(false);
          }}
        >
          {t(pending ? COPY.working : COPY.yes)}
        </button>
        <button type="button" className="btn" disabled={pending} onClick={() => setAsking(false)}>
          {t(COPY.cancel)}
        </button>
      </span>
    </div>
  );
}
