import type { Bilingual } from '@stp/shared';
import { useT } from '../app/lang-state';

/**
 * The empty state is the NORMAL state this phase — `api/` returns no rows. It carries the
 * prototype's own copy so the page reads as finished rather than broken.
 */
export function EmptyState({ message }: { readonly message: Bilingual }) {
  const t = useT();
  return <div className="empty">{t(message)}</div>;
}
