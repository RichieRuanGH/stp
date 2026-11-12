import { useEffect, useRef, useState } from 'react';

/** One choice in the arrow's menu. */
export type SplitItem = {
  readonly key: string;
  readonly label: string;
  /** A second line saying what choosing it does. */
  readonly hint?: string;
  readonly onSelect: () => void;
};

/**
 * A button with a small arrow on its right edge. The button does the usual thing; the arrow opens
 * a menu of the other things the same action can do, and choosing one does it at once.
 *
 * The menu closes on a click elsewhere, on Escape, and when something in it is chosen. While
 * `disabled` neither part can be used.
 */
export function SplitButton({
  label,
  onClick,
  items,
  disabled = false,
  menuLabel,
}: {
  readonly label: string;
  readonly onClick: () => void;
  readonly items: readonly SplitItem[];
  readonly disabled?: boolean;
  /** The accessible name of the arrow. */
  readonly menuLabel: string;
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

  // A menu left open while the action runs would be a menu over a button that is greyed out.
  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);

  return (
    <div className="split" ref={box}>
      <button type="button" className="btn split-main" disabled={disabled} onClick={onClick}>
        {label}
      </button>
      <button
        type="button"
        className="btn split-arrow"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={menuLabel}
        disabled={disabled}
        onClick={() => setOpen((o) => !o)}
      >
        <span aria-hidden="true">▾</span>
      </button>
      {open ? (
        <div className="split-menu" role="menu">
          {items.map((item) => (
            <button
              key={item.key}
              type="button"
              role="menuitem"
              className="split-item"
              onClick={() => {
                setOpen(false);
                item.onSelect();
              }}
            >
              <span>{item.label}</span>
              {item.hint ? <span className="split-hint">{item.hint}</span> : null}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
