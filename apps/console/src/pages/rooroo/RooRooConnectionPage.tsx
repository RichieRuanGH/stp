import { zodResolver } from '@hookform/resolvers/zod';
import type { Bilingual } from '@stp/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { isApiError } from '../../api/errors';
import {
  getRooRooConnection,
  saveRooRooConnection,
  testRooRooLogin,
  type RooRooConnection,
  type RooRooLoginCheck,
  type SaveRooRooConnection,
} from '../../api/rooroo';
import { useAuth } from '../../app/auth-state';
import { useT } from '../../app/lang-state';
import { FormField } from '../../components/FormField';
import { PageHead } from '../../components/PageHead';
import { Toast } from '../../components/Toast';

const COPY = {
  title: { en: 'RooRooEx connection', zh: 'RooRooEx 连接' },
  lead: {
    en: 'The broker account and authenticator used to credit customers on RooRooEx (Integral). The password and the authenticator seed are stored encrypted and are never shown again: they appear here only while you type them.',
    zh: '用于在 RooRooEx（Integral）上给客户上分的 broker 账号和验证器。密码和验证器密钥加密保存，保存后不再显示：只有在你输入时才可见。',
  },
  needs: { en: 'What to prepare', zh: '需要准备的信息' },
  needsItems: [
    {
      en: 'Base URL of Integral. UAT is https://uat.fxinside.net/fxi (https, no trailing slash).',
      zh: 'Integral 的地址。UAT 为 https://uat.fxinside.net/fxi（https，末尾不带斜杠）。',
    },
    {
      en: 'Login organisation: the organisation the broker user signs in to (for example INTDIGI11).',
      zh: '登录组织：broker 用户登录所属的组织（例如 INTDIGI11）。',
    },
    {
      en: 'Username and password of that broker user.',
      zh: '该 broker 用户的用户名和密码。',
    },
    {
      en: 'Authenticator seed: the base32 key shown when the authenticator app was set up (the text under the QR code). Without it the one-time codes Integral asks for cannot be produced.',
      zh: '验证器密钥：设置验证器 App 时显示的 base32 密钥（二维码下方的文字）。没有它就无法生成 Integral 要求的一次性验证码。',
    },
  ] satisfies Bilingual[],
  mockMode: {
    en: 'This server runs RooRooEx in mock mode: nothing is sent to Integral, whatever is saved here. Set ROOROO_EX_MODE=http to use this connection.',
    zh: '本服务当前以 mock 模式运行 RooRooEx：无论这里保存什么，都不会发给 Integral。要使用该连接，请设置 ROOROO_EX_MODE=http。',
  },
  noKey: {
    en: 'The server has no SECRET_BOX_KEY, so secrets cannot be stored. Create one with "pnpm secret:key", set it, and restart the API.',
    zh: '服务器未配置 SECRET_BOX_KEY，无法保存密钥。请用 "pnpm secret:key" 生成并配置，然后重启 API。',
  },
  noPermission: {
    en: 'You need the channel-management permission to see or change this connection.',
    zh: '查看或修改该连接需要渠道管理权限。',
  },
  notSetUp: {
    en: 'Not set up yet. Crediting is stopped until it is, and credits wait in Waiting Confirm as "not sent".',
    zh: '尚未设置。设置前上分会停止，入金以「未发送」状态在待确认中等待。',
  },
  off: {
    en: 'The connection is saved but switched off, so crediting is stopped.',
    zh: '连接已保存但处于停用状态，上分已停止。',
  },
  on: { en: 'The connection is switched on.', zh: '连接已启用。' },
  baseUrl: { en: 'Base URL', zh: '地址' },
  baseUrlHint: {
    en: 'https only, no trailing slash.',
    zh: '仅限 https，末尾不带斜杠。',
  },
  loginOrg: { en: 'Login organisation', zh: '登录组织' },
  username: { en: 'Username', zh: '用户名' },
  password: { en: 'Password', zh: '密码' },
  totpSecret: { en: 'Authenticator seed', zh: '验证器密钥' },
  totpHint: {
    en: 'Base32, letters A–Z and digits 2–7. Spaces are ignored.',
    zh: 'Base32，字母 A–Z 和数字 2–7。空格会被忽略。',
  },
  isSet: { en: 'Set', zh: '已设置' },
  changedOn: { en: 'last changed', zh: '最近修改' },
  change: { en: 'Change', zh: '修改' },
  cancel: { en: 'Cancel', zh: '取消' },
  show: { en: 'Show what I typed', zh: '显示我输入的内容' },
  hide: { en: 'Hide', zh: '隐藏' },
  neverShown: {
    en: 'Stored encrypted. It is never shown again, only replaced.',
    zh: '加密保存，之后不会再显示，只能替换。',
  },
  enabled: { en: 'Switch the connection on', zh: '启用该连接' },
  enabledHint: {
    en: 'While off, no credit is sent to Integral. Saving credentials does not switch it on by itself.',
    zh: '停用时不会向 Integral 发送任何上分。保存凭据不会自动启用。',
  },
  save: { en: 'Save', zh: '保存' },
  saving: { en: 'Saving…', zh: '保存中…' },
  saved: { en: 'RooRooEx connection saved.', zh: 'RooRooEx 连接已保存。' },
  failed: { en: 'Could not save:', zh: '保存失败：' },
  test: { en: 'Test sign-in', zh: '测试登录' },
  testing: { en: 'Signing in…', zh: '登录中…' },
  testHint: {
    en: 'Really signs in to Integral with the SAVED account and an authenticator code, to prove they work. Moves no money. Uses one one-time code, and a wrong password counts as a failed login there. Save your changes first. A success stores the session token encrypted for later calls.',
    zh: '用已保存的账号和验证器验证码真实登录 Integral，以证明它们可用。不会动钱。会消耗一个一次性验证码，密码错误会被 Integral 记为一次失败登录。请先保存修改。成功后会把会话令牌加密保存，供后续调用使用。',
  },
  testOk: {
    en: 'Signed in to Integral. The session token expires at',
    zh: '已登录 Integral。会话令牌有效至',
  },
  testOkStored: {
    en: 'It is stored encrypted and will be reused by later calls.',
    zh: '令牌已加密保存，后续调用将复用。',
  },
  testFailed: { en: 'Could not sign in:', zh: '登录失败：' },
  testNoReason: { en: 'no reason was given', zh: '未给出原因' },
  lastSaved: { en: 'Last saved', zh: '最近保存' },
  by: { en: 'by', zh: '操作人' },
  baseUrlInvalid: {
    en: 'Use an https address with no trailing slash',
    zh: '请使用 https 地址，末尾不带斜杠',
  },
  required: { en: 'This is required', zh: '请填写' },
  passwordRequired: { en: 'Enter the password', zh: '请输入密码' },
  seedInvalid: {
    en: 'Enter the base32 seed (at least 16 letters A–Z / digits 2–7)',
    zh: '请输入 base32 密钥（至少 16 位，字母 A–Z / 数字 2–7）',
  },
} as const;

type Values = {
  baseUrl: string;
  loginOrg: string;
  username: string;
  enabled: boolean;
  password: string;
  totpSecret: string;
};

const BASE_URL = /^https:\/\/\S+[^/\s]$/;
const isSeed = (v: string) => /^[A-Z2-7]{16,}$/i.test(v.replace(/[\s=]/g, ''));

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : '');

export function RooRooConnectionPage() {
  const t = useT();
  const { can } = useAuth();
  const queryClient = useQueryClient();
  const allowed = can('CHANNEL_MANAGE');

  const query = useQuery({
    queryKey: ['rooroo-connection'],
    queryFn: getRooRooConnection,
    enabled: allowed,
    // The answer carries no secret, but there is no reason to keep it around once left.
    gcTime: 0,
    // A refetch replacing the form while a secret is being typed would throw the typing away.
    refetchOnWindowFocus: false,
  });
  const conn = query.data;

  /** Whether the operator is typing a new value for each secret. Never true by default once set. */
  const [editPassword, setEditPassword] = useState(false);
  const [editSeed, setEditSeed] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [showSeed, setShowSeed] = useState(false);
  const [toast, setToast] = useState<Bilingual | null>(null);
  /** What the last sign-in test found. Cleared when the connection is saved: it was about the old one. */
  const [checked, setChecked] = useState<RooRooLoginCheck | null>(null);

  const passwordNeeded = editPassword || !conn?.passwordSet;
  const seedNeeded = editSeed || !conn?.totpSecretSet;

  const schema = useMemo(
    () =>
      z.object({
        baseUrl: z.string().trim().regex(BASE_URL, t(COPY.baseUrlInvalid)),
        loginOrg: z.string().trim().min(1, t(COPY.required)),
        username: z.string().trim().min(1, t(COPY.required)),
        enabled: z.boolean(),
        password: passwordNeeded ? z.string().min(1, t(COPY.passwordRequired)) : z.string(),
        totpSecret: seedNeeded ? z.string().refine(isSeed, t(COPY.seedInvalid)) : z.string(),
      }),
    [t, passwordNeeded, seedNeeded],
  );

  const {
    register,
    handleSubmit,
    reset,
    setValue,
    formState: { errors },
  } = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: {
      baseUrl: '',
      loginOrg: '',
      username: '',
      enabled: false,
      password: '',
      totpSecret: '',
    },
  });

  /** Puts what the server holds into the form. The two secret inputs always start empty. */
  const fillFrom = (c: RooRooConnection) => {
    reset({
      baseUrl: c.baseUrl ?? '',
      loginOrg: c.loginOrg ?? '',
      username: c.username ?? '',
      enabled: c.enabled,
      password: '',
      totpSecret: '',
    });
    setEditPassword(false);
    setEditSeed(false);
    setShowPassword(false);
    setShowSeed(false);
  };

  useEffect(() => {
    if (conn) fillFrom(conn);
    // `fillFrom` only uses setters and `reset`, which are stable.
  }, [conn]);

  const save = useMutation({
    mutationFn: (input: SaveRooRooConnection) => saveRooRooConnection(input),
    onSuccess: (saved) => {
      queryClient.setQueryData(['rooroo-connection'], saved);
      // Back to "set", with the typed secrets gone from the form and from view.
      fillFrom(saved);
      setChecked(null);
      setToast(COPY.saved);
    },
  });

  const testLogin = useMutation({
    mutationFn: testRooRooLogin,
    onMutate: () => setChecked(null),
    onSuccess: (result) => setChecked(result),
  });

  const cancelPassword = () => {
    setEditPassword(false);
    setShowPassword(false);
    setValue('password', '');
  };
  const cancelSeed = () => {
    setEditSeed(false);
    setShowSeed(false);
    setValue('totpSecret', '');
  };

  if (!allowed) {
    return (
      <div className="page">
        <PageHead title={COPY.title} lead={COPY.lead} />
        <div className="callout" role="status">
          <span>{t(COPY.noPermission)}</span>
        </div>
      </div>
    );
  }

  return (
    <div className="page">
      <PageHead title={COPY.title} lead={COPY.lead} />

      {conn?.mode === 'mock' ? (
        <div className="callout warn" role="status">
          <span>{t(COPY.mockMode)}</span>
        </div>
      ) : null}
      {conn && !conn.secretKeyConfigured ? (
        <div className="callout warn" role="alert">
          <span>{t(COPY.noKey)}</span>
        </div>
      ) : null}
      {conn ? (
        <div className="callout plain" role="status">
          <span>{t(!conn.configured ? COPY.notSetUp : conn.enabled ? COPY.on : COPY.off)}</span>
        </div>
      ) : null}
      {query.isError ? (
        <div className="callout warn" role="alert">
          <span>{query.error instanceof Error ? query.error.message : null}</span>
        </div>
      ) : null}

      <section className="board">
        <div className="callout plain" style={{ margin: 12 }}>
          <span>
            <b>{t(COPY.needs)}</b>
            <ul style={{ margin: '6px 0 0 18px' }}>
              {COPY.needsItems.map((item) => (
                <li key={item.en}>{t(item)}</li>
              ))}
            </ul>
          </span>
        </div>

        <form
          className="form formcard"
          noValidate
          autoComplete="off"
          onSubmit={handleSubmit((v) => {
            save.mutate({
              baseUrl: v.baseUrl.trim(),
              loginOrg: v.loginOrg.trim(),
              username: v.username.trim(),
              enabled: v.enabled,
              // Only what was typed. A secret left out is how "keep the stored one" is said.
              ...(passwordNeeded && v.password !== '' ? { password: v.password } : {}),
              ...(seedNeeded && v.totpSecret.trim() !== ''
                ? { totpSecret: v.totpSecret.trim() }
                : {}),
            });
          })}
        >
          <FormField
            label={COPY.baseUrl}
            hint={COPY.baseUrlHint}
            htmlFor="rr-baseUrl"
            required
            error={errors.baseUrl?.message}
          >
            <input
              id="rr-baseUrl"
              className="mono"
              placeholder="https://uat.fxinside.net/fxi"
              {...register('baseUrl')}
            />
          </FormField>

          <FormField
            label={COPY.loginOrg}
            htmlFor="rr-loginOrg"
            required
            error={errors.loginOrg?.message}
          >
            <input id="rr-loginOrg" className="mono" {...register('loginOrg')} />
          </FormField>

          <FormField
            label={COPY.username}
            htmlFor="rr-username"
            required
            error={errors.username?.message}
          >
            <input id="rr-username" autoComplete="off" {...register('username')} />
          </FormField>

          <SecretField
            id="rr-password"
            label={COPY.password}
            isSet={conn?.passwordSet ?? false}
            changedAt={conn?.passwordChangedAt ?? null}
            editing={passwordNeeded}
            canCancel={editPassword}
            shown={showPassword}
            error={errors.password?.message}
            onChange={() => setEditPassword(true)}
            onCancel={cancelPassword}
            onToggleShown={() => setShowPassword((s) => !s)}
            input={(type) => (
              <input
                id="rr-password"
                type={type}
                autoComplete="new-password"
                spellCheck={false}
                autoCapitalize="off"
                {...register('password')}
              />
            )}
          />

          <SecretField
            id="rr-totp"
            label={COPY.totpSecret}
            hint={COPY.totpHint}
            isSet={conn?.totpSecretSet ?? false}
            changedAt={conn?.totpSecretChangedAt ?? null}
            editing={seedNeeded}
            canCancel={editSeed}
            shown={showSeed}
            error={errors.totpSecret?.message}
            onChange={() => setEditSeed(true)}
            onCancel={cancelSeed}
            onToggleShown={() => setShowSeed((s) => !s)}
            input={(type) => (
              <input
                id="rr-totp"
                type={type}
                className="mono"
                autoComplete="off"
                spellCheck={false}
                autoCapitalize="off"
                {...register('totpSecret')}
              />
            )}
          />

          <div className="fg">
            <label htmlFor="rr-enabled" style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <input id="rr-enabled" type="checkbox" {...register('enabled')} />
              {t(COPY.enabled)}
            </label>
            <span className="hint">{t(COPY.enabledHint)}</span>
          </div>

          {save.isError ? (
            <div className="callout warn" role="alert">
              <span>
                <b>{t(COPY.failed)}</b> {save.error instanceof Error ? save.error.message : null}
                {isApiError(save.error) && save.error.requestId ? (
                  <span className="st-sub mono">{save.error.requestId}</span>
                ) : null}
              </span>
            </div>
          ) : null}

          {conn?.updatedAt ? (
            <span className="hint">
              {t(COPY.lastSaved)} {when(conn.updatedAt)}
              {conn.updatedBy ? ` ${t(COPY.by)} ${conn.updatedBy}` : ''}
            </span>
          ) : null}

          <div className="acts-row">
            <button
              type="submit"
              className="btn primary"
              disabled={save.isPending || (conn !== undefined && !conn.secretKeyConfigured)}
            >
              {t(save.isPending ? COPY.saving : COPY.save)}
            </button>
            <button
              type="button"
              className="btn"
              disabled={
                testLogin.isPending || !conn?.configured || conn.secretKeyConfigured === false
              }
              onClick={() => testLogin.mutate()}
            >
              {t(testLogin.isPending ? COPY.testing : COPY.test)}
            </button>
          </div>
          <span className="hint">{t(COPY.testHint)}</span>

          {checked?.ok ? (
            <div className="callout plain" role="status">
              <span>
                {t(COPY.testOk)} {when(checked.expiresAt)}. {t(COPY.testOkStored)}
              </span>
            </div>
          ) : null}
          {checked && !checked.ok ? (
            <div className="callout warn" role="alert">
              <span>
                <b>{t(COPY.testFailed)}</b> {checked.reason ?? t(COPY.testNoReason)}
              </span>
            </div>
          ) : null}
          {testLogin.isError ? (
            <div className="callout warn" role="alert">
              <span>
                <b>{t(COPY.testFailed)}</b>{' '}
                {testLogin.error instanceof Error ? testLogin.error.message : null}
                {isApiError(testLogin.error) && testLogin.error.requestId ? (
                  <span className="st-sub mono">{testLogin.error.requestId}</span>
                ) : null}
              </span>
            </div>
          ) : null}
        </form>
      </section>

      <Toast message={toast} onDismiss={() => setToast(null)} />
    </div>
  );
}

/**
 * One of the two secrets.
 *
 * Once set, it is shown as "Set · last changed …" and nothing else: there is no value to show,
 * because none is ever returned. Its input exists only while the operator is entering or changing
 * it — and then they can reveal what THEY typed, to check it. Cancelling or saving empties it.
 */
function SecretField({
  id,
  label,
  hint,
  isSet,
  changedAt,
  editing,
  canCancel,
  shown,
  error,
  onChange,
  onCancel,
  onToggleShown,
  input,
}: {
  readonly id: string;
  readonly label: Bilingual;
  readonly hint?: Bilingual;
  readonly isSet: boolean;
  readonly changedAt: string | null;
  readonly editing: boolean;
  readonly canCancel: boolean;
  readonly shown: boolean;
  readonly error: string | undefined;
  readonly onChange: () => void;
  readonly onCancel: () => void;
  readonly onToggleShown: () => void;
  readonly input: (type: 'text' | 'password') => ReactNode;
}) {
  const t = useT();

  if (!editing) {
    return (
      <div className="fg">
        <span className="flabel">{t(label)}</span>
        <div className="frozenval" style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
          <span>
            {t(COPY.isSet)} · {t(COPY.changedOn)} {when(changedAt)}
          </span>
          <button type="button" className="btn" onClick={onChange}>
            {t(COPY.change)}
          </button>
        </div>
        <span className="hint">{t(COPY.neverShown)}</span>
      </div>
    );
  }

  return (
    <FormField label={label} hint={hint ?? COPY.neverShown} htmlFor={id} required error={error}>
      <div style={{ display: 'flex', gap: 8 }}>
        <div style={{ flex: 1 }}>{input(shown ? 'text' : 'password')}</div>
        <button type="button" className="btn" onClick={onToggleShown} aria-pressed={shown}>
          {t(shown ? COPY.hide : COPY.show)}
        </button>
        {isSet && canCancel ? (
          <button type="button" className="btn" onClick={onCancel}>
            {t(COPY.cancel)}
          </button>
        ) : null}
      </div>
    </FormField>
  );
}
