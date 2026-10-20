import type { Bilingual } from '@stp/shared';
import { useEffect, useRef, type ReactNode } from 'react';
import { useT } from '../app/lang-state';

const CLOSE = { en: 'Close', zh: '关闭' } as const;

/**
 * The side panel, with the prototype's markup (console-prototype.html:757-778 and panelShell
 * at :883-891):
 *
 *   div.scrim + aside.panel > div.ph (div.row: h2 + button.x, optional sub row)
 *                           + div.pb (body) + optional div.pf (footer)
 *
 * `mono` keeps the prototype's monospace title for transaction numbers; other panels use the
 * prototype's `.ptitle` sans title.
 */
export function Drawer({
  open,
  title,
  onClose,
  children,
  sub,
  foot,
  mono = false,
}: {
  readonly open: boolean;
  readonly title: Bilingual | string;
  readonly onClose: () => void;
  readonly children: ReactNode;
  readonly sub?: ReactNode;
  readonly foot?: ReactNode;
  readonly mono?: boolean | undefined;
}) {
  const t = useT();
  const closeBtn = useRef<HTMLButtonElement>(null);
  const label = typeof title === 'string' ? title : t(title);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    // The prototype focuses the close button when a panel opens.
    closeBtn.current?.focus();
    return () => document.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <>
      <div className="scrim" onClick={onClose} />
      <aside className="panel" role="dialog" aria-modal="true" aria-label={label}>
        <div className="ph">
          <div className="row">
            <h2 className={mono ? undefined : 'ptitle'}>{label}</h2>
            <button
              type="button"
              className="x"
              ref={closeBtn}
              aria-label={t(CLOSE)}
              onClick={onClose}
            >
              ×
            </button>
          </div>
          {sub ? (
            <div className="row" style={{ alignItems: 'center' }}>
              {sub}
            </div>
          ) : null}
        </div>
        <div className="pb">{children}</div>
        {foot ? <div className="pf">{foot}</div> : null}
      </aside>
    </>
  );
}
