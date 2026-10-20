import { zodResolver } from '@hookform/resolvers/zod';
import { useMemo, useState } from 'react';
import { useForm } from 'react-hook-form';
import { useLocation, useNavigate } from 'react-router-dom';
import { z } from 'zod';
import { isApiError } from '../../api/errors';
import { useAuth } from '../../app/auth-state';
import { useLang, useT } from '../../app/lang-state';
import { FormField } from '../../components/FormField';
import { BrandMark } from '../../components/Icon';

const COPY = {
  lead: { en: 'Straight-through processing console', zh: '直通式处理控制台' },
  username: { en: 'Email / username', zh: '邮箱 / 用户名' },
  password: { en: 'Password', zh: '密码' },
  submit: { en: 'Sign in', zh: '登录' },
  submitting: { en: 'Signing in…', zh: '登录中…' },
  failed: {
    en: 'Could not sign in. Please try again.',
    zh: '登录失败，请重试。',
  },
  usernameRequired: { en: 'Email or username is required', zh: '请输入邮箱或用户名' },
  passwordRequired: { en: 'Password is required', zh: '请输入密码' },
} as const;

type Values = { username: string; password: string };

export function LoginPage() {
  const t = useT();
  const { lang, setLang } = useLang();
  const { signIn } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  // Where RequireAuth sent us from. Only same-app paths are honoured: a value that is not a
  // single-slash path (e.g. "//evil.example") is ignored, so this cannot become an open
  // redirect.
  const from = (location.state as { from?: unknown } | null)?.from;
  const returnTo =
    typeof from === 'string' && from.startsWith('/') && !from.startsWith('//') && from !== '/login'
      ? from
      : '/choose';

  // The schema is rebuilt when the language changes so validation messages are translated
  // too. An operator working in 中文 should not meet an English error.
  const schema = useMemo(
    () =>
      z.object({
        username: z.string().trim().min(1, t(COPY.usernameRequired)),
        password: z.string().min(1, t(COPY.passwordRequired)),
      }),
    [t],
  );

  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<Values>({ resolver: zodResolver(schema) });

  /** The API's refusal, shown above the button. Null while nothing has failed. */
  const [failure, setFailure] = useState<string | null>(null);

  return (
    <div className="entry-screen">
      <form
        className="board entry-card form"
        noValidate
        onSubmit={handleSubmit(async (v) => {
          setFailure(null);
          try {
            // The password is sent exactly as typed: trimming it would let two different
            // passwords open the same account.
            await signIn(v.username.trim(), v.password);
            navigate(returnTo, { replace: true });
          } catch (e) {
            // The API answers a wrong password and an unknown username identically, on
            // purpose, so this one message covers both.
            setFailure(isApiError(e) ? e.message : t(COPY.failed));
          }
        })}
      >
        <div className="entry-brand">
          <BrandMark />
          <div>
            <b>STP Console</b>
            <small>{t(COPY.lead)}</small>
          </div>
        </div>

        <FormField
          label={COPY.username}
          htmlFor="username"
          required
          error={errors.username?.message}
        >
          <input id="username" autoComplete="username" {...register('username')} />
        </FormField>

        <FormField
          label={COPY.password}
          htmlFor="password"
          required
          error={errors.password?.message}
        >
          <input
            id="password"
            type="password"
            autoComplete="current-password"
            {...register('password')}
          />
        </FormField>

        {failure ? (
          <div className="callout warn" role="alert">
            <span>{failure}</span>
          </div>
        ) : null}

        <button
          type="submit"
          className="btn primary"
          style={{ justifyContent: 'center' }}
          disabled={isSubmitting}
        >
          {isSubmitting ? t(COPY.submitting) : t(COPY.submit)}
        </button>

        {/* No "forgot password" or sign-up link: an administrator creates accounts and resets
            logins, and an affordance leading nowhere is worse than none. */}

        <div className="lang" role="group" style={{ justifySelf: 'center' }}>
          <button type="button" aria-pressed={lang === 'en'} onClick={() => setLang('en')}>
            EN
          </button>
          <button type="button" aria-pressed={lang === 'zh'} onClick={() => setLang('zh')}>
            中文
          </button>
        </div>
      </form>
    </div>
  );
}
