import type { Bilingual } from '@stp/shared';
import { useEffect } from 'react';
import { useT } from '../app/lang-state';

/** How long it stays. Long enough to read a sentence, short enough not to sit over the page. */
const DISMISS_MS = 6000;

/**
 * A short confirmation, with the prototype's markup (console-prototype.html, `.toast`).
 *
 * It exists for the actions whose success takes the thing acted on OFF the screen. A re-match
 * that works moves the deposit out of the Waiting Confirm queue and a mark-failed closes it, so
 * the panel is gone and so is the row — and without this, a working action and a click that did
 * nothing look identical.
 *
 * `role="status"` rather than `alert`: it is a confirmation, not a problem, and a screen reader
 * should not interrupt what it is reading for it.
 */
export function Toast({
  message,
  onDismiss,
}: {
  readonly message: Bilingual | null;
  readonly onDismiss: () => void;
}) {
  const t = useT();

  useEffect(() => {
    if (!message) return;
    const timer = setTimeout(onDismiss, DISMISS_MS);
    // Cleared on change as well as unmount: a second action inside the window would otherwise
    // have the first one's timer dismiss its message early.
    return () => clearTimeout(timer);
  }, [message, onDismiss]);

  if (!message) return null;
  return (
    <div className="toast" role="status">
      {t(message)}
    </div>
  );
}
