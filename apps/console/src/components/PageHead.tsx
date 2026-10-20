import type { Bilingual } from '@stp/shared';
import type { ReactNode } from 'react';
import { useT } from '../app/lang-state';

/**
 * The page header, with the prototype's markup (console-prototype.html:642, :667-670):
 *
 *   div.pagehead > div > h1 + p,  then an optional div.actions
 */
export function PageHead({
  title,
  lead,
  actions,
}: {
  readonly title: Bilingual;
  readonly lead?: Bilingual | null | undefined;
  readonly actions?: ReactNode;
}) {
  const t = useT();
  return (
    <div className="pagehead">
      <div>
        <h1>{t(title)}</h1>
        {lead ? <p>{t(lead)}</p> : null}
      </div>
      {actions ? <div className="actions">{actions}</div> : null}
    </div>
  );
}
