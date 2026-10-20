import { zodResolver } from '@hookform/resolvers/zod';
import { useMemo, useState } from 'react';
import { useForm } from 'react-hook-form';
import { useNavigate } from 'react-router-dom';
import { passwordProblems } from '@stp/shared';
import { z } from 'zod';
import { changePassword } from '../../api/auth';
import { isApiError } from '../../api/errors';
import { useAuth } from '../../app/auth-state';
import { useT } from '../../app/lang-state';
import { FormField } from '../../components/FormField';
import { BrandMark } from '../../components/Icon';

const COPY = {
  title: { en: 'Choose a new password', zh: '设置新密码' },
  forced: {
    en: 'You signed in with a one-time password. Choose your own before you continue.',
    zh: '你使用的是一次性密码。请先设置自己的密码再继续。',
  },
  current: { en: 'Current password', zh: '当前密码' },
  next: { en: 'New password', zh: '新密码' },
  again: { en: 'New password again', zh: '再次输入新密码' },
  submit: { en: 'Change password', zh: '修改密码' },
  working: { en: 'Saving…', zh: '保存中…' },
  signOut: { en: 'Sign out', zh: '退出登录' },
  required: { en: 'Required', zh: '必填' },
  mismatch: { en: 'The two new passwords do not match', zh: '两次输入的新密码不一致' },
  rule: {
    en: '10 to 20 characters (at least the minimum the security policy sets), with an upper-case letter, a lower-case letter and a special character such as ! @ # $ %. It must differ from the current one.',
    zh: '长度 10–20 位（且不低于安全策略设定的最短长度），必须同时包含大写字母、小写字母和特殊字符（如 ! @ # $ %），且不能与当前密码相同。',
  },
  problems: {
    TOO_SHORT: { en: 'Too short: at least 10 characters', zh: '太短：至少 10 位' },
    TOO_LONG: { en: 'Too long: at most 20 characters', zh: '太长：最多 20 位' },
    NO_UPPER: { en: 'Needs an upper-case letter', zh: '需要包含大写字母' },
    NO_LOWER: { en: 'Needs a lower-case letter', zh: '需要包含小写字母' },
    NO_SPECIAL: { en: 'Needs a special character', zh: '需要包含特殊字符' },
  },
} as const;

type Values = { currentPassword: string; newPassword: string; again: string };

/**
 * Where a person on a one-time password lands — and anyone who wants to change their own.
 *
 * Until this is done nothing else in the console works for them (the API answers 403
 * `PASSWORD_CHANGE_REQUIRED`), so the route guard sends them here. The length rule is the
 * policy's and lives on the server; the page shows its answer rather than guessing a number.
 */
export function ChangePasswordPage() {
  const t = useT();
  const { mustChangePassword, refresh, signOut } = useAuth();
  const navigate = useNavigate();
  const [failure, setFailure] = useState<string | null>(null);

  const schema = useMemo(
    () =>
      z
        .object({
          currentPassword: z.string().min(1, t(COPY.required)),
          // The length floor and the character classes are checked here so the person is told
          // before sending; the policy's own minimum (which can be higher) is the server's call.
          newPassword: z
            .string()
            .min(1, t(COPY.required))
            .superRefine((value, ctx) => {
              for (const p of passwordProblems(value)) {
                ctx.addIssue({ code: 'custom', message: t(COPY.problems[p]) });
              }
            }),
          again: z.string().min(1, t(COPY.required)),
        })
        .refine((v) => v.newPassword === v.again, { path: ['again'], message: t(COPY.mismatch) }),
    [t],
  );
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<Values>({ resolver: zodResolver(schema) });

  return (
    <div className="entry-screen">
      <form
        className="board entry-card form"
        noValidate
        onSubmit={handleSubmit(async (v) => {
          setFailure(null);
          try {
            await changePassword(v.currentPassword, v.newPassword);
            await refresh();
            navigate('/choose', { replace: true });
          } catch (e) {
            setFailure(isApiError(e) ? e.message : String(e));
          }
        })}
      >
        <div className="entry-brand">
          <BrandMark />
          <div>
            <b>STP Console</b>
            <small>{t(COPY.title)}</small>
          </div>
        </div>

        {mustChangePassword ? (
          <div className="callout" role="note">
            <span>{t(COPY.forced)}</span>
          </div>
        ) : null}

        <FormField
          label={COPY.current}
          htmlFor="cp-current"
          required
          error={errors.currentPassword?.message}
        >
          <input
            id="cp-current"
            type="password"
            autoComplete="current-password"
            {...register('currentPassword')}
          />
        </FormField>
        <FormField
          label={COPY.next}
          htmlFor="cp-new"
          hint={COPY.rule}
          required
          error={errors.newPassword?.message}
        >
          <input
            id="cp-new"
            type="password"
            autoComplete="new-password"
            {...register('newPassword')}
          />
        </FormField>
        <FormField label={COPY.again} htmlFor="cp-again" required error={errors.again?.message}>
          <input id="cp-again" type="password" autoComplete="new-password" {...register('again')} />
        </FormField>

        {failure ? (
          <div className="callout warn" role="alert">
            <span>{failure}</span>
          </div>
        ) : null}

        <div className="btnrow">
          <button type="submit" className="btn primary" disabled={isSubmitting}>
            {t(isSubmitting ? COPY.working : COPY.submit)}
          </button>
          <button type="button" className="btn" onClick={() => void signOut()}>
            {t(COPY.signOut)}
          </button>
        </div>
      </form>
    </div>
  );
}
