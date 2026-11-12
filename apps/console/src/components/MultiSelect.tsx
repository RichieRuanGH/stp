import { useEffect, useRef, useState } from 'react';

/**
 * A filter that takes several values: a button showing what is chosen, and a menu of checkboxes.
 *
 * A native `<select multiple>` is a list box that needs ctrl-click, which nobody finds. This keeps
 * the menu closed until asked, closes it on a click elsewhere or Escape, and shows a value that is
 * chosen but not among the options (it can arrive from a link before the options are read).
 *
 * Nothing chosen means "all": the caller decides what that means, and `allLabel` says it.
 */
export function MultiSelect({
  id,
  options,
  value,
  onChange,
  allLabel,
  clearLabel,
  countLabel,
}: {
  readonly id: string;
  readonly options: readonly string[];
  readonly value: readonly string[];
  readonly onChange: (next: readonly string[]) => void;
  /** Shown when nothing is chosen. */
  readonly allLabel: string;
  readonly clearLabel: string;
  /** Shown instead of the list when more than three are chosen. */
  readonly countLabel: (n: number) => string;
}) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('mousedown', away);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);

  const shown = [...new Set([...options, ...value])].sort();
  const toggle = (code: string) =>
    onChange(value.includes(code) ? value.filter((v) => v !== code) : [...value, code]);
  const summary =
    value.length === 0
      ? allLabel
      : value.length <= 3
        ? [...value].sort().join(', ')
        : countLabel(value.length);

  return (
    <div className="multiselect" ref={box}>
      <button
        id={id}
        type="button"
        className="ms-button"
        aria-haspopup="true"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        <span>{summary}</span>
        <span aria-hidden="true">▾</span>
      </button>
      {open ? (
        <div className="ms-menu" role="group" aria-labelledby={id}>
          {shown.map((code) => (
            <label key={code} className="ms-item">
              <input type="checkbox" checked={value.includes(code)} onChange={() => toggle(code)} />
              <span className="mono">{code}</span>
            </label>
          ))}
          {value.length > 0 ? (
            <button type="button" className="ms-clear" onClick={() => onChange([])}>
              {clearLabel}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
