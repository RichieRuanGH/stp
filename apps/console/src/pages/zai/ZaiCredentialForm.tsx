import { zodResolver } from '@hookform/resolvers/zod';
import type { Bilingual } from '@stp/shared';
import { useMemo, useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import type { AddZaiCredential } from '../../api/zai';
import { useT } from '../../app/lang-state';
import { FormField } from '../../components/FormField';

const COPY = {
  name: { en: 'Name', zh: '名称' },
  nameHint: {
    en: 'Tells the credentials apart in the list, e.g. "CloudtechX pre-live". Must be unique.',
    zh: '用来在列表里区分各条凭证，例如“CloudtechX pre-live”。不能重名。',
  },
  environment: { en: 'Environment', zh: '环境' },
  environmentHint: {
    en: 'Which Zai these credentials belong to. Choosing it fills in that environment’s three addresses below; change any of them if yours differ, and a change you made is kept when you switch. Pre-live and Production have separate credentials and data.',
    zh: '这组凭证属于哪个 Zai 环境。选择后会自动填入该环境对应的下面三个地址；如果你的地址不同可以直接修改，切换环境时不会覆盖你改过的地址。Pre-live 和 Production 的凭证与数据互相独立。',
  },
  prelive: { en: 'Pre-live', zh: 'Pre-live（测试）' },
  production: { en: 'Production', zh: 'Production（生产）' },
  tokenUrl: { en: 'Token endpoint', zh: 'Token Endpoint（令牌地址）' },
  coreApiUrl: { en: 'Core API address', zh: '核心 API 地址' },
  platformApiUrl: { en: 'Platform API address', zh: '平台 API 地址' },
  credentials: { en: 'Credentials', zh: '凭证' },
  credentialsNote: {
    en: 'The client id, the client secret and the scope are stored encrypted and are never shown again.',
    zh: 'Client ID、Client Secret 和 Scope 都加密保存，保存后不再显示。',
  },
  clientId: { en: 'Client ID', zh: 'Client ID' },
  clientSecret: { en: 'Client secret', zh: 'Client Secret' },
  scope: { en: 'Scope', zh: 'Scope' },
  scopeHint: {
    en: 'Encodes the platform the token is for.',
    zh: '标识令牌所属的平台。',
  },
  show: { en: 'Show what I typed', zh: '显示我输入的内容' },
  hide: { en: 'Hide', zh: '隐藏' },
  enable: {
    en: 'Use this credential now (replaces the one in use)',
    zh: '立即启用这条凭证（替换当前使用的那条）',
  },
  enableHint: {
    en: 'Left off, it is only added to the list; switch it on from there later.',
    zh: '不勾选则只加入列表，之后可在列表里启用。',
  },
  required: { en: 'This is required', zh: '必填' },
  urlInvalid: {
    en: 'Must be an https address with no trailing slash',
    zh: '必须是 https 地址，末尾不带斜杠',
  },
  save: { en: 'Add credential', zh: '添加凭证' },
  saving: { en: 'Adding…', zh: '添加中…' },
  cancel: { en: 'Cancel', zh: '取消' },
} as const;

/**
 * The default address of each field, per environment. Choosing the environment fills them in; the
 * operator can change any of them, and a field they changed keeps its value when the environment is
 * switched (only a field still holding the previous environment's default is replaced).
 *
 * Sources (Zai's developer documentation, read 2026-11-13):
 *   - token: the "Token" reference lists the authentication servers, `au-0000.sandbox.auth.assemblypay.com`
 *     (pre-live) and `au-0000.auth.assemblypay.com` (production); the token path is `/tokens` on the
 *     pre-live one, and is assumed to be the same on production;
 *   - core: the "Environments" guide, `test.api.promisepay.com` (pre-live) and `secure.api.promisepay.com`
 *     (live);
 *   - platform: not on Zai's environments page. Pre-live was confirmed by calling it; production is
 *     from public API catalogues, so it carries a "confirm with Zai" note.
 */
export const ADDRESSES = {
  PRELIVE: {
    token: 'https://au-0000.sandbox.auth.assemblypay.com/tokens',
    core: 'https://test.api.promisepay.com',
    platform: 'https://sandbox.au-0000.api.assemblypay.com',
  },
  PRODUCTION: {
    token: 'https://au-0000.auth.assemblypay.com/tokens',
    core: 'https://secure.api.promisepay.com',
    platform: 'https://au-0000.api.assemblypay.com',
  },
} as const;

export type Addresses = { tokenUrl: string; coreApiUrl: string; platformApiUrl: string };

/**
 * What the three address fields hold after the environment is switched. A field the operator
 * changed is theirs and is kept; only an empty field, or one still holding the previous
 * environment's default, takes the new environment's default.
 */
export function addressesAfterSwitch(
  current: Addresses,
  from: 'PRODUCTION' | 'PRELIVE',
  to: 'PRODUCTION' | 'PRELIVE',
): Addresses {
  const was = ADDRESSES[from];
  const now = ADDRESSES[to];
  const pick = (typed: string, before: string, after: string) =>
    typed.trim() === '' || typed.trim() === before ? after : typed;
  return {
    tokenUrl: pick(current.tokenUrl, was.token, now.token),
    coreApiUrl: pick(current.coreApiUrl, was.core, now.core),
    platformApiUrl: pick(current.platformApiUrl, was.platform, now.platform),
  };
}

/** What each address is for and which one to enter, for the chosen environment. */
function addressHints(
  env: 'PRODUCTION' | 'PRELIVE',
): Record<'token' | 'core' | 'platform', Bilingual> {
  const a = ADDRESSES[env];
  const live = env === 'PRODUCTION';
  return {
    token: {
      en: `Zai’s authentication service: the client id, secret and scope are exchanged for a token here. Default: ${a.token}${live ? ' (the host is on Zai’s Token page; the /tokens path follows the pre-live one: confirm it in the Zai Dashboard)' : ''}. https, no trailing slash.`,
      zh: `Zai 的认证服务：用 Client ID、Secret、Scope 在这里换令牌。默认 ${a.token}${live ? '（主机名来自 Zai 的 Token 文档，/tokens 路径按 Pre-live 推出，请在 Zai Dashboard 确认）' : ''}。https，末尾不带斜杠。`,
    },
    core: {
      en: `Zai’s core API: users, wallet accounts, items, transactions and bank accounts. Default: ${a.core} (from Zai’s Environments guide). https, no trailing slash.`,
      zh: `Zai 的核心 API：用户、钱包账户、item、交易、银行账户。默认 ${a.core}（来自 Zai 的 Environments 文档）。https，末尾不带斜杠。`,
    },
    platform: {
      en: `Zai’s platform API: virtual accounts, PayIDs, payer details (supplementary data) and webhooks. Default: ${a.platform}${live ? ' (not on Zai’s Environments page: it comes from public API listings, so confirm it with Zai before using it)' : ' (confirmed by calling it)'}. https, no trailing slash.`,
      zh: `Zai 的平台 API：虚拟账户、PayID、付款方信息（补充数据）和 webhook。默认 ${a.platform}${live ? '（Zai 的 Environments 页面没有这个地址，来自公开的 API 目录，使用前请向 Zai 确认）' : '（已实际调用确认）'}。https，末尾不带斜杠。`,
    },
  };
}

const HTTPS_URL = /^https:\/\/\S+[^/\s]$/;

type Values = {
  name: string;
  environment: 'PRODUCTION' | 'PRELIVE';
  tokenUrl: string;
  coreApiUrl: string;
  platformApiUrl: string;
  clientId: string;
  clientSecret: string;
  scope: string;
  enable: boolean;
};

/**
 * Adds one Zai credential. Nothing is prefilled, not even the addresses: the operator types them
 * in. The client secret is the only masked input, and everything typed is cleared with the form
 * once the credential is stored.
 */
export function ZaiCredentialForm({
  pending,
  onSubmit,
  onCancel,
}: {
  readonly pending: boolean;
  readonly onSubmit: (values: AddZaiCredential) => void;
  readonly onCancel: () => void;
}) {
  const t = useT();
  const [showSecret, setShowSecret] = useState(false);

  const schema = useMemo(() => {
    const required = z.string().trim().min(1, t(COPY.required));
    const url = z.string().trim().regex(HTTPS_URL, t(COPY.urlInvalid));
    return z.object({
      name: required.max(100),
      environment: z.enum(['PRODUCTION', 'PRELIVE']),
      tokenUrl: url,
      coreApiUrl: url,
      platformApiUrl: url,
      clientId: required,
      clientSecret: z.string().min(1, t(COPY.required)),
      scope: required,
      enable: z.boolean(),
    });
  }, [t]);

  const {
    register,
    handleSubmit,
    watch,
    getValues,
    setValue,
    formState: { errors },
  } = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: {
      name: '',
      environment: 'PRELIVE',
      tokenUrl: ADDRESSES.PRELIVE.token,
      coreApiUrl: ADDRESSES.PRELIVE.core,
      platformApiUrl: ADDRESSES.PRELIVE.platform,
      clientId: '',
      clientSecret: '',
      scope: '',
      enable: false,
    },
  });

  const environment = watch('environment');
  const hints = addressHints(environment);

  /**
   * Choosing the environment fills in its addresses. A field the operator changed is theirs and is
   * left alone: only an empty field, or one still holding the previous environment's default, is
   * replaced.
   */
  const previous = useRef<'PRODUCTION' | 'PRELIVE'>('PRELIVE');
  const environmentField = register('environment', {
    onChange: (e: { target: { value: string } }) => {
      const next = e.target.value === 'PRODUCTION' ? 'PRODUCTION' : 'PRELIVE';
      const filled = addressesAfterSwitch(
        {
          tokenUrl: getValues('tokenUrl'),
          coreApiUrl: getValues('coreApiUrl'),
          platformApiUrl: getValues('platformApiUrl'),
        },
        previous.current,
        next,
      );
      setValue('tokenUrl', filled.tokenUrl);
      setValue('coreApiUrl', filled.coreApiUrl);
      setValue('platformApiUrl', filled.platformApiUrl);
      previous.current = next;
    },
  });

  return (
    <form
      className="zai-form"
      onSubmit={handleSubmit((v) => onSubmit({ ...v, name: v.name.trim() }))}
      noValidate
    >
      <FormField
        label={COPY.name}
        hint={COPY.nameHint}
        error={errors.name?.message}
        required
        htmlFor="zc-name"
      >
        <input id="zc-name" type="text" autoComplete="off" {...register('name')} />
      </FormField>

      <FormField
        label={COPY.environment}
        hint={COPY.environmentHint}
        error={errors.environment?.message}
        required
        htmlFor="zc-env"
      >
        <select id="zc-env" {...environmentField}>
          <option value="PRELIVE">{t(COPY.prelive)}</option>
          <option value="PRODUCTION">{t(COPY.production)}</option>
        </select>
      </FormField>

      <FormField
        label={COPY.tokenUrl}
        hint={hints.token}
        error={errors.tokenUrl?.message}
        required
        htmlFor="zc-token"
      >
        <input
          id="zc-token"
          type="text"
          autoComplete="off"
          spellCheck={false}
          {...register('tokenUrl')}
        />
      </FormField>
      <FormField
        label={COPY.coreApiUrl}
        hint={hints.core}
        error={errors.coreApiUrl?.message}
        required
        htmlFor="zc-core"
      >
        <input
          id="zc-core"
          type="text"
          autoComplete="off"
          spellCheck={false}
          {...register('coreApiUrl')}
        />
      </FormField>
      <FormField
        label={COPY.platformApiUrl}
        hint={hints.platform}
        error={errors.platformApiUrl?.message}
        required
        htmlFor="zc-platform"
      >
        <input
          id="zc-platform"
          type="text"
          autoComplete="off"
          spellCheck={false}
          {...register('platformApiUrl')}
        />
      </FormField>

      <div className="sec">
        <h4>{t(COPY.credentials)}</h4>
        <p className="hint">{t(COPY.credentialsNote)}</p>
      </div>
      <FormField label={COPY.clientId} error={errors.clientId?.message} required htmlFor="zc-id">
        <input
          id="zc-id"
          type="text"
          autoComplete="off"
          spellCheck={false}
          {...register('clientId')}
        />
      </FormField>
      <FormField
        label={COPY.clientSecret}
        error={errors.clientSecret?.message}
        required
        htmlFor="zc-secret"
      >
        <input
          id="zc-secret"
          type={showSecret ? 'text' : 'password'}
          autoComplete="new-password"
          spellCheck={false}
          {...register('clientSecret')}
        />
        <button
          type="button"
          className="btn"
          aria-pressed={showSecret}
          onClick={() => setShowSecret((s) => !s)}
          style={{ marginTop: 6 }}
        >
          {t(showSecret ? COPY.hide : COPY.show)}
        </button>
      </FormField>
      <FormField
        label={COPY.scope}
        hint={COPY.scopeHint}
        error={errors.scope?.message}
        required
        htmlFor="zc-scope"
      >
        <input
          id="zc-scope"
          type="text"
          autoComplete="off"
          spellCheck={false}
          {...register('scope')}
        />
      </FormField>

      <FormField label={COPY.enable} hint={COPY.enableHint} htmlFor="zc-enable">
        <input id="zc-enable" type="checkbox" {...register('enable')} />
      </FormField>

      <div className="btnrow">
        <button type="submit" className="btn primary" disabled={pending}>
          {t(pending ? COPY.saving : COPY.save)}
        </button>
        <button type="button" className="btn" disabled={pending} onClick={onCancel}>
          {t(COPY.cancel)}
        </button>
      </div>
    </form>
  );
}
