import { useState } from 'react';
import { useT } from '../app/lang-state';

const COPY = {
  issued: { en: 'One-time password for', zh: '一次性密码，用户：' },
  note: {
    en: 'Shown once and not stored anywhere. Give it to them privately. They must change it at first sign-in.',
    zh: '仅显示这一次，系统不保存明文。请私下交给对方，对方首次登录必须修改。',
  },
  copy: { en: 'Copy', zh: '复制' },
  copied: { en: 'Copied', zh: '已复制' },
  dismiss: { en: 'I have noted it', zh: '我已记下' },
} as const;

/**
 * A one-time password, on screen exactly as long as it takes to pass it on. It is the only place
 * the plain text ever exists: the server keeps a hash, and nothing else shows it again.
 */
export function IssuedPassword({
  username,
  password,
  onDismiss,
}: {
  readonly username: string;
  readonly password: string;
  readonly onDismiss: () => void;
}) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  return (
    <div className="callout" role="alert">
      <span>
        <b>
          {t(COPY.issued)} {username}
        </b>
        <span className="mono" style={{ display: 'block', fontSize: 18, margin: '6px 0' }}>
          {password}
        </span>
        {t(COPY.note)}
        <span className="btnrow" style={{ marginTop: 8 }}>
          <button
            type="button"
            className="btn"
            onClick={() => {
              void navigator.clipboard
                .writeText(password)
                .then(() => setCopied(true))
                .catch(() => undefined);
            }}
          >
            {t(copied ? COPY.copied : COPY.copy)}
          </button>
          <button type="button" className="btn primary" onClick={onDismiss}>
            {t(COPY.dismiss)}
          </button>
        </span>
      </span>
    </div>
  );
}
