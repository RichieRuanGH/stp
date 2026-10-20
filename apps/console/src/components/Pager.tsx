import type { Bilingual } from '@stp/shared';
import { useT } from '../app/lang-state';

const COPY = {
  prev: { en: 'Previous', zh: '上一页' },
  next: { en: 'Next', zh: '下一页' },
  shown: { en: 'shown', zh: '条' },
} as const;

/** The pager, with the prototype's markup (console-prototype.html:695). */
export function Pager({
  total,
  shown,
  offset = 0,
  note,
  onPrev,
  onNext,
}: {
  readonly total: number;
  /** Rows on this page. */
  readonly shown: number;
  /** Rows before this page. 0 for a list that is not paged. */
  readonly offset?: number | undefined;
  readonly note?: Bilingual | undefined;
  readonly onPrev?: (() => void) | undefined;
  readonly onNext?: (() => void) | undefined;
}) {
  const t = useT();
  return (
    <div className="pager">
      <span>
        {note
          ? t(note)
          : offset > 0 || offset + shown < total
            ? `${offset + 1}–${offset + shown} / ${total} ${t(COPY.shown)}`
            : `${shown} / ${total} ${t(COPY.shown)}`}
      </span>
      <span style={{ display: 'flex', gap: 6 }}>
        <button type="button" className="btn" onClick={onPrev} disabled={!onPrev || offset === 0}>
          {t(COPY.prev)}
        </button>
        <button
          type="button"
          className="btn"
          onClick={onNext}
          disabled={!onNext || offset + shown >= total}
        >
          {t(COPY.next)}
        </button>
      </span>
    </div>
  );
}
