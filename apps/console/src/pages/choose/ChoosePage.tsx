import { Link } from 'react-router-dom';
import { useLang, useT } from '../../app/lang-state';
import { BrandMark, Icon } from '../../components/Icon';

/**
 * The old Express app's address. Exported because the root landing page
 * (`public/index.html`, plan Task 22) points at the same two destinations, and a hardcoded
 * copy in two places is how one of them ends up stale.
 *
 * In production this becomes the deployed host. Change it here and in `public/index.html`.
 */
export const LEGACY_SYSTEM_URL = 'http://localhost:3001/balance-ops.html';

const COPY = {
  title: { en: 'Choose a system', zh: '选择系统' },
  lead: {
    en: 'Two systems run side by side while the STP Console is built.',
    zh: 'STP Console 建设期间，两套系统并行运行。',
  },
  newTag: { en: 'New system', zh: '新系统' },
  newTitle: { en: 'STP Console', zh: 'STP Console' },
  newDesc: {
    en: 'Deposits, Waiting Confirm, customers and the whitelist. Phase 1: interface only, no data yet.',
    zh: '入金、待确认、客户和白名单。第一阶段：仅界面，暂无数据。',
  },
  oldTag: { en: 'Existing system', zh: '老系统' },
  oldTitle: { en: 'Balance Ops', zh: 'Balance Ops' },
  oldDesc: {
    en: 'Customer trading-account balance operations, the Jira ledger and the Integral configuration.',
    zh: '客户交易账户余额上下分、Jira 工单账本和 Integral 配置。',
  },
  oldWarn: {
    en: 'Opens in the existing app, which signs in separately.',
    zh: '在原有系统中打开，该系统需要单独登录。',
  },
} as const;

export function ChoosePage() {
  const t = useT();
  const { lang, setLang } = useLang();

  return (
    <div className="entry-screen">
      <div className="entry-wide">
        <div className="pagehead">
          <div className="entry-brand">
            <BrandMark />
            <div>
              <h1>{t(COPY.title)}</h1>
              <p>{t(COPY.lead)}</p>
            </div>
          </div>
          <div className="actions">
            <div className="lang" role="group">
              <button type="button" aria-pressed={lang === 'en'} onClick={() => setLang('en')}>
                EN
              </button>
              <button type="button" aria-pressed={lang === 'zh'} onClick={() => setLang('zh')}>
                中文
              </button>
            </div>
          </div>
        </div>

        <div className="choose-cards">
          <Link to="/deposits" className="board choose-card primary">
            <Icon name="down" width={22} height={22} style={{ color: 'var(--accent)' }} />
            <span className="tagline">{t(COPY.newTag)}</span>
            <strong>{t(COPY.newTitle)}</strong>
            <span className="note">{t(COPY.newDesc)}</span>
          </Link>

          {/* An external origin, so a plain anchor rather than a router Link. */}
          <a href={LEGACY_SYSTEM_URL} className="board choose-card">
            <Icon name="swap" width={22} height={22} style={{ color: 'var(--accent)' }} />
            <span className="tagline">{t(COPY.oldTag)}</span>
            <strong>{t(COPY.oldTitle)}</strong>
            <span className="note">{t(COPY.oldDesc)}</span>
            <div className="callout">
              <span>{t(COPY.oldWarn)}</span>
            </div>
          </a>
        </div>
      </div>
    </div>
  );
}
