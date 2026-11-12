import type { ReactNode } from 'react';
import { useEffect, useRef, useState } from 'react';

/** How long it stays when nobody is touching it. */
const STAY_MS = 3000;
/** The fade at the end; the notice is removed once it has played. */
const LEAVE_MS = 200;

/**
 * Where the cards go: a column at the top right, under the top bar, above the page. Cards that are
 * shown at the same time stack in it instead of lying on top of each other, and it moves nothing.
 */
export function SideNoticeStack({ children }: { readonly children: ReactNode }) {
  return <div className="side-notice-stack">{children}</div>;
}

/** What the card is about: a plain fact, something that did not fully work, something that failed. */
export type SideNoticeTone = 'info' | 'warn' | 'error';

/**
 * A small card that slides in at the right edge, says one thing, and goes away by itself.
 *
 * For a fact that is worth a glance and not worth a place in the page: it vanishes three seconds
 * after it appears, unless the mouse is on it or something in it has focus, in which case it waits
 * and starts counting again when the pointer or focus leaves. Its close button, and anything the
 * caller puts inside, work as usual.
 *
 * `persist` is for something still going on ("checking…"): it stays until the caller stops
 * rendering it. Otherwise the caller owns whether it is shown: `onDismiss` is called once, after
 * the fade, and the caller stops rendering it.
 *
 * Put it inside a `SideNoticeStack`.
 */
export function SideNotice({
  title,
  children,
  onDismiss,
  closeLabel,
  tone = 'info',
  persist = false,
}: {
  readonly title: string;
  readonly children: ReactNode;
  readonly onDismiss?: () => void;
  /** The accessible name of the close button. */
  readonly closeLabel: string;
  readonly tone?: SideNoticeTone;
  readonly persist?: boolean;
}) {
  const [hover, setHover] = useState(false);
  const [focus, setFocus] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const held = hover || focus;

  // Read through a ref: a caller that passes a new function every render must not restart the fade.
  const dismiss = useRef(onDismiss);
  useEffect(() => {
    dismiss.current = onDismiss;
  });

  useEffect(() => {
    if (persist || held || leaving) return;
    const id = setTimeout(() => setLeaving(true), STAY_MS);
    return () => clearTimeout(id);
  }, [persist, held, leaving]);

  useEffect(() => {
    if (!leaving) return;
    const id = setTimeout(() => dismiss.current?.(), LEAVE_MS);
    return () => clearTimeout(id);
  }, [leaving]);

  return (
    <aside
      className={`side-notice ${tone}${leaving ? ' leaving' : ''}`}
      role={tone === 'error' ? 'alert' : 'status'}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      onFocus={() => setFocus(true)}
      onBlur={() => setFocus(false)}
    >
      <div className="side-notice-head">
        <b>{title}</b>
        {persist ? null : (
          <button
            type="button"
            className="side-notice-close"
            aria-label={closeLabel}
            onClick={() => setLeaving(true)}
          >
            ×
          </button>
        )}
      </div>
      <div className="side-notice-body">{children}</div>
    </aside>
  );
}
