import type { Bilingual } from '@stp/shared';
import { useT } from '../app/lang-state';

/**
 * A field that must never be offered as an edit (CLAUDE.md; decisions.md §4: to change a
 * whitelist entry's type or format, disable it and add a new one).
 *
 * It uses the prototype's .fg / .flabel / .hint markup and LOOKS like its read-only control,
 * but renders TEXT (`.frozenval`, styles/extras.css), never an input — a disabled or readonly
 * control is one prop away from being editable.
 */
export function FrozenField({
  label,
  value,
  reason,
}: {
  readonly label: Bilingual;
  readonly value: string;
  readonly reason: Bilingual;
}) {
  const t = useT();
  return (
    <div className="fg">
      <span className="flabel">{t(label)}</span>
      <div className="frozenval mono">{value}</div>
      <span className="hint">{t(reason)}</span>
    </div>
  );
}
