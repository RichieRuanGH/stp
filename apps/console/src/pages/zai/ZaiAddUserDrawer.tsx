import type { Bilingual } from '@stp/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import {
  createZaiUser,
  linkZaiUser,
  listCustomersWithoutZaiUser,
  lookupZaiUser,
  type ZaiLink,
  type ZaiLookup,
} from '../../api/zai-users';
import { useT } from '../../app/lang-state';
import { Drawer } from '../../components/Drawer';
import { FormField } from '../../components/FormField';
import { dollars, errorText, RequestId, StatePill } from './zai-shared';

const COPY = {
  title: { en: 'Add a Zai user', zh: '添加 Zai 用户' },
  tabCreate: { en: 'Create new', zh: '新建' },
  tabLink: { en: 'Link existing', zh: '关联已有' },
  customer: { en: 'Customer', zh: '客户' },
  customerHint: {
    en: 'Active customers with no Zai user yet. Type to narrow the list.',
    zh: '还没有 Zai 用户的活跃客户。输入文字可缩小范围。',
  },
  customerSearch: { en: 'Search by name', zh: '按名称搜索' },
  customerPick: { en: 'Choose a customer…', zh: '选择客户…' },
  customerNone: { en: 'No customer matches', zh: '没有匹配的客户' },
  createLead: {
    en: 'Creates the customer’s user at Zai. A wallet comes with it. The virtual account is created afterwards, on the Zai accounts page, once Zai has approved the user.',
    zh: '在 Zai 上为客户创建用户，钱包随用户自动生成。虚拟账户之后在“Zai 账户配置”页创建，需等 Zai 批准该用户。',
  },
  email: { en: 'Email', zh: '邮箱' },
  firstName: { en: 'First name', zh: '名' },
  lastName: { en: 'Last name', zh: '姓' },
  country: { en: 'Country', zh: '国家' },
  countryHint: { en: 'Three-letter ISO code, e.g. AUS.', zh: '三位 ISO 国家代码，例如 AUS。' },
  required: { en: 'This is required', zh: '必填' },
  emailInvalid: { en: 'Not a valid email address', zh: '邮箱格式不对' },
  countryInvalid: { en: 'Three capital letters, e.g. AUS', zh: '三个大写字母，例如 AUS' },
  create: { en: 'Create Zai user', zh: '创建 Zai 用户' },
  creating: { en: 'Creating…', zh: '创建中…' },
  createFailed: { en: 'Could not create the user:', zh: '创建用户失败：' },
  linkLead: {
    en: 'For a user that already exists on Zai (made in Zai’s own console, say). Paste its Zai user ID and look it up: you see what Zai holds before anything is stored.',
    zh: '用于 Zai 上已经存在的用户（比如在 Zai 自己的后台创建的）。粘贴它的 Zai 用户 ID 并查询：保存之前先看 Zai 上的内容。',
  },
  zaiUserId: { en: 'Zai user ID', zh: 'Zai 用户 ID' },
  lookUp: { en: 'Look up', zh: '查询' },
  looking: { en: 'Looking up…', zh: '查询中…' },
  lookupFailed: { en: 'Could not look the user up:', zh: '查询用户失败：' },
  previewTitle: { en: 'What Zai holds', zh: 'Zai 上的内容' },
  name: { en: 'Name', zh: '姓名' },
  emailAt: { en: 'Email', zh: '邮箱' },
  state: { en: 'Verification', zh: '验证状态' },
  canReceive: { en: 'Can receive', zh: '可收款' },
  yes: { en: 'Yes', zh: '可以' },
  no: { en: 'Not yet', zh: '暂不可以' },
  wallets: { en: 'Wallets', zh: '钱包' },
  chooseWallet: {
    en: 'This user has more than one wallet. Choose the one to link.',
    zh: '这个用户有多个钱包，请选择要关联的那个。',
  },
  walletLine: { en: 'balance', zh: '余额' },
  deposits: { en: 'deposits already received', zh: '笔入金已收到' },
  claimedBy: { en: 'already belongs to', zh: '已属于' },
  hasVa: { en: 'Virtual account', zh: '虚拟账户' },
  vaNote: { en: 'Virtual accounts could not be read:', zh: '虚拟账户无法读取：' },
  userTaken: { en: 'This Zai user is already linked to', zh: '这个 Zai 用户已经关联给' },
  customerTaken: {
    en: 'This customer already has a Zai user in this environment. Unlink it first to use another.',
    zh: '这个客户在当前环境已经有 Zai 用户。要换一个，请先解除关联。',
  },
  link: { en: 'Link to this customer', zh: '关联到该客户' },
  linking: { en: 'Linking…', zh: '关联中…' },
  linkFailed: { en: 'Could not link the user:', zh: '关联用户失败：' },
  cancel: { en: 'Cancel', zh: '取消' },
} as const;

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** The customers that can still be given a Zai user. A search narrows the server's answer. */
function CustomerPicker({
  id,
  value,
  onChange,
}: {
  readonly id: string;
  readonly value: string;
  readonly onChange: (customerId: string) => void;
}) {
  const t = useT();
  const [typed, setTyped] = useState('');
  const [search, setSearch] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setSearch(typed.trim()), 250);
    return () => clearTimeout(timer);
  }, [typed]);
  const options = useQuery({
    queryKey: ['zai-customers', search],
    queryFn: () => listCustomersWithoutZaiUser(search),
    gcTime: 0,
  });
  const customers = options.data ?? [];
  return (
    <>
      <input
        type="search"
        value={typed}
        placeholder={t(COPY.customerSearch)}
        aria-label={t(COPY.customerSearch)}
        autoComplete="off"
        onChange={(e) => setTyped(e.target.value)}
      />
      <select
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        style={{ marginTop: 6 }}
      >
        <option value="">
          {t(customers.length === 0 && !options.isPending ? COPY.customerNone : COPY.customerPick)}
        </option>
        {customers.map((c) => (
          <option key={c.customerId} value={c.customerId}>
            {c.customerName}
          </option>
        ))}
      </select>
    </>
  );
}

function Failure({ title, error }: { readonly title: Bilingual; readonly error: unknown }) {
  const t = useT();
  return (
    <div className="callout" role="alert" style={{ marginTop: 12 }}>
      <span>
        <b>{t(title)}</b> {errorText(error)}
        <RequestId error={error} />
      </span>
    </div>
  );
}

/**
 * Adds a Zai user to a customer, either by creating one at Zai or by claiming one that exists. Both
 * end the same way: a link, listed on the page. Nothing is stored by looking a user up.
 */
export function ZaiAddUserDrawer({
  open,
  onClose,
  onDone,
}: {
  readonly open: boolean;
  readonly onClose: () => void;
  /** Called with the link that was made, after the panel has been told to close. */
  readonly onDone: (link: ZaiLink, how: 'CREATED' | 'LINKED') => void;
}) {
  const t = useT();
  const [tab, setTab] = useState<'create' | 'link'>('create');
  return (
    <Drawer open={open} title={COPY.title} onClose={onClose}>
      {open ? (
        <>
          <div className="tabs" role="tablist">
            {(['create', 'link'] as const).map((k) => (
              <button
                key={k}
                type="button"
                role="tab"
                aria-selected={tab === k}
                className={`tab${tab === k ? ' on' : ''}`}
                onClick={() => setTab(k)}
              >
                {t(k === 'create' ? COPY.tabCreate : COPY.tabLink)}
              </button>
            ))}
          </div>
          <div style={{ marginTop: 14 }}>
            {tab === 'create' ? (
              <CreateForm onCancel={onClose} onDone={(l) => onDone(l, 'CREATED')} />
            ) : (
              <LinkForm onCancel={onClose} onDone={(l) => onDone(l, 'LINKED')} />
            )}
          </div>
        </>
      ) : null}
    </Drawer>
  );
}

function CreateForm({
  onCancel,
  onDone,
}: {
  readonly onCancel: () => void;
  readonly onDone: (link: ZaiLink) => void;
}) {
  const t = useT();
  const [customerId, setCustomerId] = useState('');
  const [email, setEmail] = useState('');
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [country, setCountry] = useState('AUS');
  const [submitted, setSubmitted] = useState(false);

  const create = useMutation({ mutationFn: createZaiUser, onSuccess: onDone });

  const errors = {
    customer: customerId ? undefined : t(COPY.required),
    email: !email.trim()
      ? t(COPY.required)
      : EMAIL.test(email.trim())
        ? undefined
        : t(COPY.emailInvalid),
    first: firstName.trim() ? undefined : t(COPY.required),
    last: lastName.trim() ? undefined : t(COPY.required),
    country: /^[A-Z]{3}$/.test(country.trim()) ? undefined : t(COPY.countryInvalid),
  };
  const valid = Object.values(errors).every((e) => e === undefined);
  const shown = (e: string | undefined) => (submitted ? e : undefined);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setSubmitted(true);
    if (!valid) return;
    create.mutate({
      customerId,
      email: email.trim(),
      firstName: firstName.trim(),
      lastName: lastName.trim(),
      country: country.trim(),
    });
  };

  return (
    <form className="zai-form" onSubmit={submit} noValidate>
      <p className="hint" style={{ marginBottom: 14 }}>
        {t(COPY.createLead)}
      </p>
      <FormField
        label={COPY.customer}
        hint={COPY.customerHint}
        error={shown(errors.customer)}
        required
        htmlFor="zu-customer"
      >
        <CustomerPicker id="zu-customer" value={customerId} onChange={setCustomerId} />
      </FormField>
      <FormField label={COPY.email} error={shown(errors.email)} required htmlFor="zu-email">
        <input
          id="zu-email"
          type="email"
          autoComplete="off"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
      </FormField>
      <FormField label={COPY.firstName} error={shown(errors.first)} required htmlFor="zu-first">
        <input
          id="zu-first"
          type="text"
          autoComplete="off"
          value={firstName}
          onChange={(e) => setFirstName(e.target.value)}
        />
      </FormField>
      <FormField label={COPY.lastName} error={shown(errors.last)} required htmlFor="zu-last">
        <input
          id="zu-last"
          type="text"
          autoComplete="off"
          value={lastName}
          onChange={(e) => setLastName(e.target.value)}
        />
      </FormField>
      <FormField
        label={COPY.country}
        hint={COPY.countryHint}
        error={shown(errors.country)}
        required
        htmlFor="zu-country"
      >
        <input
          id="zu-country"
          type="text"
          autoComplete="off"
          maxLength={3}
          value={country}
          onChange={(e) => setCountry(e.target.value.toUpperCase())}
        />
      </FormField>
      <div className="btnrow">
        <button type="submit" className="btn primary" disabled={create.isPending}>
          {t(create.isPending ? COPY.creating : COPY.create)}
        </button>
        <button type="button" className="btn" onClick={onCancel}>
          {t(COPY.cancel)}
        </button>
      </div>
      {create.isError ? <Failure title={COPY.createFailed} error={create.error} /> : null}
    </form>
  );
}

function LinkForm({
  onCancel,
  onDone,
}: {
  readonly onCancel: () => void;
  readonly onDone: (link: ZaiLink) => void;
}) {
  const t = useT();
  const [customerId, setCustomerId] = useState('');
  const [zaiUserId, setZaiUserId] = useState('');
  const [walletId, setWalletId] = useState('');
  /** What was looked up, for which customer and user: changing either makes it stale. */
  const [found, setFound] = useState<{
    customerId: string;
    zaiUserId: string;
    data: ZaiLookup;
  } | null>(null);

  const lookup = useMutation({
    mutationFn: lookupZaiUser,
    onSuccess: (data, v) => {
      setFound({ ...v, data });
      setWalletId(data.wallets.length === 1 ? (data.wallets[0]?.id ?? '') : '');
    },
  });
  const link = useMutation({ mutationFn: linkZaiUser, onSuccess: onDone });

  const preview =
    found && found.customerId === customerId && found.zaiUserId === zaiUserId.trim()
      ? found.data
      : null;
  const canLookUp = customerId !== '' && zaiUserId.trim() !== '';
  const refusal = preview?.alreadyLinkedTo
    ? `${t(COPY.userTaken)} ${preview.alreadyLinkedTo.customerName}.`
    : preview?.customerAlreadyLinked
      ? t(COPY.customerTaken)
      : null;
  const needsWallet = preview !== null && preview.wallets.length > 1 && walletId === '';
  const canLink = preview !== null && refusal === null && !needsWallet;

  return (
    <form
      className="zai-form"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        if (canLookUp) lookup.mutate({ customerId, zaiUserId: zaiUserId.trim() });
      }}
    >
      <p className="hint" style={{ marginBottom: 14 }}>
        {t(COPY.linkLead)}
      </p>
      <FormField label={COPY.customer} hint={COPY.customerHint} required htmlFor="zl-customer">
        <CustomerPicker id="zl-customer" value={customerId} onChange={setCustomerId} />
      </FormField>
      <FormField label={COPY.zaiUserId} required htmlFor="zl-user">
        <input
          id="zl-user"
          type="text"
          autoComplete="off"
          spellCheck={false}
          value={zaiUserId}
          onChange={(e) => setZaiUserId(e.target.value)}
        />
      </FormField>
      <div className="btnrow">
        <button type="submit" className="btn" disabled={!canLookUp || lookup.isPending}>
          {t(lookup.isPending ? COPY.looking : COPY.lookUp)}
        </button>
        <button type="button" className="btn" onClick={onCancel}>
          {t(COPY.cancel)}
        </button>
      </div>
      {lookup.isError ? <Failure title={COPY.lookupFailed} error={lookup.error} /> : null}

      {preview ? (
        <div className="sec" style={{ marginTop: 16 }}>
          <h4>{t(COPY.previewTitle)}</h4>
          <dl className="kv">
            <Row label={COPY.name}>{preview.user.name ?? '—'}</Row>
            <Row label={COPY.emailAt}>{preview.user.email ?? '—'}</Row>
            <Row label={COPY.state}>
              <StatePill state={preview.user.verificationState} held={preview.user.heldState} />
            </Row>
            <Row label={COPY.canReceive}>
              {preview.canReceive ? (
                t(COPY.yes)
              ) : (
                <>
                  {t(COPY.no)}
                  <span className="st-sub">{preview.receiveBlockedReason}</span>
                </>
              )}
            </Row>
            <Row label={COPY.wallets}>
              {preview.wallets.length === 0
                ? '—'
                : preview.wallets.map((w) => (
                    <label key={w.id} style={{ display: 'block', marginBottom: 8 }}>
                      {preview.wallets.length > 1 ? (
                        <input
                          type="radio"
                          name="zl-wallet"
                          checked={walletId === w.id}
                          onChange={() => setWalletId(w.id)}
                          style={{ marginRight: 6 }}
                        />
                      ) : null}
                      <span className="mono">{w.id}</span>
                      <span className="st-sub">
                        {t(COPY.walletLine)}: {dollars(w.balance)} {w.currency ?? ''} ·{' '}
                        {w.depositsReceived} {t(COPY.deposits)}
                        {w.linkedToCustomer ? ` · ${t(COPY.claimedBy)} ${w.linkedToCustomer}` : ''}
                      </span>
                      {w.virtualAccount ? (
                        <span className="st-sub">
                          {t(COPY.hasVa)}:{' '}
                          {w.virtualAccount.bsb && w.virtualAccount.accountNumber
                            ? `${w.virtualAccount.bsb} · ${w.virtualAccount.accountNumber} `
                            : ''}
                          ({w.virtualAccount.status})
                        </span>
                      ) : null}
                    </label>
                  ))}
            </Row>
          </dl>
          {preview.virtualAccountsNote ? (
            <p className="hint">
              {t(COPY.vaNote)} {preview.virtualAccountsNote}
            </p>
          ) : null}
          {needsWallet ? <p className="hint">{t(COPY.chooseWallet)}</p> : null}
          {refusal ? (
            <div className="callout" role="alert">
              <span>{refusal}</span>
            </div>
          ) : null}
          <div className="btnrow" style={{ marginTop: 12 }}>
            <button
              type="button"
              className="btn primary"
              disabled={!canLink || link.isPending}
              onClick={() =>
                link.mutate({
                  customerId,
                  zaiUserId: zaiUserId.trim(),
                  ...(walletId ? { walletAccountId: walletId } : {}),
                })
              }
            >
              {t(link.isPending ? COPY.linking : COPY.link)}
            </button>
          </div>
          {link.isError ? <Failure title={COPY.linkFailed} error={link.error} /> : null}
        </div>
      ) : null}
    </form>
  );
}

function Row({ label, children }: { readonly label: Bilingual; readonly children: ReactNode }) {
  const t = useT();
  return (
    <>
      <dt>{t(label)}</dt>
      <dd>{children}</dd>
    </>
  );
}
