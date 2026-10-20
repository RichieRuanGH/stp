import { Link } from 'react-router-dom';
import { useT } from '../../app/lang-state';
import { PageHead } from '../../components/PageHead';

const COPY = {
  heading: { en: 'Page not found', zh: '页面不存在' },
  body: {
    en: 'This address is not part of the console. Pick a page from the navigation on the left.',
    zh: '该地址不属于控制台。请从左侧导航选择页面。',
  },
  back: { en: 'Deposit transactions', zh: '入金交易' },
} as const;

/**
 * Rendered INSIDE the shell, so the rail is available: a user who mistypes a URL should be
 * able to navigate out, not be stranded on a bare error page.
 */
export function NotFoundPage() {
  const t = useT();
  return (
    <div className="page" data-testid="not-found">
      <PageHead
        title={COPY.heading}
        lead={COPY.body}
        actions={
          <Link className="btn" to="/deposits">
            {t(COPY.back)}
          </Link>
        }
      />
    </div>
  );
}
