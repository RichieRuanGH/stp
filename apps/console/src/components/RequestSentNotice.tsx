import { Link } from 'react-router-dom';
import { useT } from '../app/lang-state';

const COPY = {
  before: {
    en: 'Request sent. Nothing has changed yet: a second person has to approve it in the',
    zh: '请求已发出。目前还没有任何变更：需要第二个人在',
  },
  link: { en: 'Approval queue', zh: '审批队列' },
  after: { en: '.', zh: '中审批。' },
} as const;

/** Said whenever a change was asked for rather than made, so nobody believes it has happened. */
export function RequestSentNotice() {
  const t = useT();
  return (
    <div className="callout" role="status">
      <span>
        {t(COPY.before)} <Link to="/approvals">{t(COPY.link)}</Link>
        {t(COPY.after)}
      </span>
    </div>
  );
}
