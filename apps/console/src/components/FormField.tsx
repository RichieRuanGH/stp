import type { Bilingual } from '@stp/shared';
import type { ReactNode } from 'react';
import { useT } from '../app/lang-state';

/**
 * A form field, with the prototype's markup (fieldHtml, console-prototype.html:1021-1025):
 *
 *   div.fg > label (+ i.req) + control + span.hint + span.err
 *
 * The error REPLACES the hint: once a value is wrong, the correction is what matters.
 * `fiat-account-formats.md` requires a field's error to render under that field, and this is
 * the one component that owns that slot.
 */
export function FormField({
  label,
  hint,
  error,
  required,
  htmlFor,
  children,
}: {
  readonly label: Bilingual;
  readonly hint?: Bilingual | undefined;
  readonly error?: string | undefined;
  readonly required?: boolean | undefined;
  readonly htmlFor: string;
  readonly children: ReactNode;
}) {
  const t = useT();
  return (
    <div className="fg">
      <label htmlFor={htmlFor}>
        {t(label)}
        {required ? (
          <>
            {' '}
            <i className="req">*</i>
          </>
        ) : null}
      </label>
      {children}
      {error ? (
        <span className="err" id={`${htmlFor}-err`} role="alert">
          {error}
        </span>
      ) : hint ? (
        <span className="hint" id={`${htmlFor}-hint`}>
          {t(hint)}
        </span>
      ) : null}
    </div>
  );
}
