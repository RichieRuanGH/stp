import type { NavItem } from '@stp/shared';
import { useT } from '../app/lang-state';
import { PageHead } from './PageHead';

/** Prototype copy, console-prototype.html:512-515. */
const COPY = {
  planWhat: { en: 'What this page will contain', zh: '页面将包含' },
  planScope: { en: 'Scope', zh: '范围' },
  planWho: { en: 'Who can use it', zh: '使用权限' },
  cur: { en: 'Current scope', zh: '当前范围' },
  res: { en: 'Reserved', zh: '预留' },
  curNote: {
    en: 'Built in the next step, in the same style as Deposit transactions.',
    zh: '下一步按入金交易页的样式制作。',
  },
  resNote: {
    en: 'Space kept in the navigation. Designed in a later phase.',
    zh: '导航中预留位置，后续阶段设计。',
  },
} as const;

/**
 * A page that is in the navigation but not built this sprint. Markup is the prototype's
 * renderPlan (console-prototype.html:640-648), including the skeleton bar widths.
 */
export function PlaceholderPage({ item }: { readonly item: NavItem }) {
  const t = useT();
  const reserved = item.scope === 'res';

  return (
    <div className="page">
      <PageHead title={item.title} lead={item.purpose} />
      <div className="plan">
        <div>
          <h2>{t(COPY.planWhat)}</h2>
          <ul>
            {item.parts.map((p) => (
              <li key={p.en}>{t(p)}</li>
            ))}
          </ul>
          <div className="skeleton" aria-hidden="true">
            <div style={{ width: '92%' }} />
            <div style={{ width: '76%' }} />
            <div style={{ width: '84%' }} />
          </div>
        </div>
        <div>
          <h2>{t(COPY.planScope)}</h2>
          <p>
            <span className={`badge ${reserved ? 'res' : 'cur'}`}>
              {t(reserved ? COPY.res : COPY.cur)}
            </span>{' '}
            {t(reserved ? COPY.resNote : COPY.curNote)}
          </p>
          <h2>{t(COPY.planWho)}</h2>
          <p>{item.perm ? t(item.perm) : '—'}</p>
        </div>
      </div>
    </div>
  );
}
