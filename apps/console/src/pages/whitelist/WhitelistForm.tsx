import { ACCOUNT_NUMBER_LABEL, INSTITUTION_CODE_LABEL } from '@stp/shared';
import { customerLabel } from '../../lib/customer-label';
import { zodResolver } from '@hookform/resolvers/zod';
import { useMemo, useState, type ReactNode } from 'react';
import { useForm, type FieldErrors, type UseFormRegister } from 'react-hook-form';
import { z } from 'zod';
import type { WhitelistEntry } from '../../api/types';
import { useT } from '../../app/lang-state';
import { AccountFields } from '../../components/AccountFields';
import { ApprovalField } from '../../components/ApprovalField';
import { FormField } from '../../components/FormField';
import { FrozenField } from '../../components/FrozenField';
import { accountNumberSchemaFor, institutionCodeSchemaFor } from '../../lib/account-schema';

const COPY = {
  entryType: { en: 'Entry type', zh: '条目类型' },
  bank: { en: 'Bank account', zh: '银行账户' },
  crypto: { en: 'Crypto address', zh: '加密地址' },
  frozen: {
    en: 'Cannot change after creation. To change it, disable this entry and add a new one.',
    zh: '创建后不可修改。如需变更，请停用该条目并新增一条。',
  },
  customer: { en: 'Customer', zh: '客户' },
  customerRequired: { en: 'Customer is required', zh: '请选择客户' },
  customerPick: { en: 'Choose a customer', zh: '请选择客户' },
  /**
   * Both NOT NULL in `customer.whitelist_entry`, and both `@MinLength(1)` in the DTO. The form
   * collected neither, so every save would have been refused with a validation error naming
   * fields that were not on the operator's screen.
   */
  label: { en: 'Label', zh: '标签' },
  labelHint: {
    en: 'What you call this account in the list, e.g. "CBA operating account".',
    zh: '该账户在列表中的名称，例如"CBA 运营账户"。',
  },
  labelRequired: { en: 'Label is required', zh: '请填写标签' },
  currency: { en: 'Currency', zh: '币种' },
  assets: { en: 'Assets', zh: '资产' },
  assetPlaceholder: { en: 'e.g. AUD, USD, USDT_ERC20', zh: '例如 AUD、USD、USDT_ERC20' },
  addAsset: { en: '+ Add asset', zh: '+ 添加资产' },
  removeAsset: { en: 'Remove', zh: '移除' },
  assetsHint: {
    en: 'One entry is made for each asset, listed and switched off separately. Exactly as the channel spells it. Not used for matching.',
    zh: '每个资产单独生成一条白名单，分别显示、分别停用。与渠道的写法完全一致，不参与匹配。',
  },
  assetsRequired: { en: 'Give at least one asset', zh: '请至少填写一个资产' },
  assetsDuplicate: { en: 'The same asset is listed twice', zh: '资产重复' },
  /**
   * decisions.md §3: stored exactly as given and never consulted when matching. Free text
   * rather than a list, because the authority on the spelling is the channel that sends it —
   * a fixed list here would be a second authority, and the wrong one.
   */
  currencyHint: {
    en: 'Exactly as the channel spells it, e.g. AUD, GBP, USDT_ERC20. Not used for matching.',
    zh: '与渠道的写法完全一致，例如 AUD、GBP、USDT_ERC20。不参与匹配。',
  },
  currencyRequired: { en: 'Currency is required', zh: '请填写币种' },
  address: { en: 'Address', zh: '地址' },
  addressRequired: { en: 'Address is required', zh: '请填写地址' },
  network: { en: 'Network', zh: '网络' },
  networkRequired: { en: 'Network is required', zh: '请填写网络' },
  tag: { en: 'Tag', zh: 'Tag' },
  note: { en: 'Note', zh: '备注' },
  /**
   * NOT an approval promise. `iam.approval_policy` seeds WHITELIST_CREATE and WHITELIST_UPDATE
   * as LOG_ONLY: dual approval is a later sprint (Richie, 2026-10-07). This entry decides
   * which customer a deposit is credited to, so the operator must know that nobody checks it
   * after them.
   */
  audited: {
    en: 'This entry is used for matching as soon as it is saved. The change is recorded in the audit log under your name.',
    zh: '保存后该条目立即用于匹配。该修改以你的名义记入审计日志。',
  },
  save: { en: 'Save', zh: '保存' },
  submitForApproval: { en: 'Submit for approval', zh: '提交审批' },
} as const;

/** One option in the customer picker. The page fetches these; the form stays a pure component. */
export type CustomerOption = { readonly id: string; readonly name: string };

export function WhitelistForm({
  mode,
  entry,
  customers,
  needsApproval = false,
  assetsSection,
  onSubmit,
}: {
  readonly mode: 'create' | 'edit';
  readonly entry?: WhitelistEntry | undefined;
  readonly customers: readonly CustomerOption[];
  /** True when saving only asks for the change: a second person has to approve it. */
  readonly needsApproval?: boolean;
  /**
   * On an edit: the section that lists, adds and removes the account's assets. Shown where the
   * single currency would be; without it (a reader who may not edit) the entry's own currency is.
   */
  readonly assetsSection?: ReactNode;
  readonly onSubmit: (values: unknown) => void;
}) {
  const t = useT();
  const [reason, setReason] = useState('');
  const [reasonMissing, setReasonMissing] = useState(false);
  const [entryType, setEntryType] = useState<'BANK' | 'CRYPTO'>(entry?.entryType ?? 'BANK');
  /** The assets of a new account: one row each, one entry made for each. */
  const [assets, setAssets] = useState<string[]>(['']);
  const [assetsError, setAssetsError] = useState<string | null>(null);

  const schema = useMemo(() => {
    const common = {
      customerId: z.string().trim().min(1, t(COPY.customerRequired)),
      label: z.string().trim().min(1, t(COPY.labelRequired)),
      note: z.string().trim(),
    };
    /**
     * An edit changes the label and the note, nothing else (the API takes nothing else). The rest
     * is the entry as it already is, and for a bank account the institution and number are not on
     * the form at all, so requiring them here made Save do nothing: the check failed on fields the
     * operator could not see, and no message could be shown for them.
     */
    if (mode === 'edit') {
      return z.object({
        customerId: z.string(),
        label: common.label,
        note: common.note,
        address: z.string(),
        network: z.string(),
        tag: z.string(),
        institutionCode: z.string(),
        accountNumber: z.string(),
      });
    }
    if (entryType === 'CRYPTO') {
      return z.object({
        ...common,
        address: z.string().trim().min(1, t(COPY.addressRequired)),
        network: z.string().trim().min(1, t(COPY.networkRequired)),
        tag: z.string().trim(),
      });
    }
    return z.object({
      ...common,
      institutionCode: institutionCodeSchemaFor(t),
      accountNumber: accountNumberSchemaFor(t),
    });
  }, [entryType, mode, t]);

  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm({
    resolver: zodResolver(schema),
    defaultValues: {
      customerId: entry?.customerId ?? '',
      label: entry?.label ?? '',
      note: entry?.note ?? '',
      address: entry?.address ?? '',
      network: entry?.network ?? '',
      tag: entry?.tag ?? '',
      // Only meaningful on a new entry: an existing one shows its account as frozen text.
      institutionCode: '',
      accountNumber: '',
    },
  });

  const err = (name: string) =>
    (errors as Record<string, { message?: string } | undefined>)[name]?.message;

  /**
   * `decisions.md` §4 and a database trigger: a whitelist entry's type and its account cannot
   * change after creation. On an edit form they are TEXT, never a control — not even
   * a disabled one. A disabled control still says "this is a field you would edit", and it
   * is one prop away from being editable.
   */
  const frozen = mode === 'edit' && entry;

  return (
    <form
      className="form"
      noValidate
      // entryType lives in component state (it decides which fields are registered), so it is
      // added to the submitted values here.
      onSubmit={handleSubmit((v) => {
        if (needsApproval && !reason.trim()) {
          setReasonMissing(true);
          return;
        }
        // Assets: trimmed, empty rows dropped, none repeated. An edit has just its own asset.
        const given = assets.map((a) => a.trim()).filter(Boolean);
        if (!frozen) {
          if (given.length === 0) {
            setAssetsError(t(COPY.assetsRequired));
            return;
          }
          if (new Set(given.map((a) => a.toUpperCase())).size !== given.length) {
            setAssetsError(t(COPY.assetsDuplicate));
            return;
          }
        }
        setAssetsError(null);
        onSubmit({
          ...v,
          currencies: frozen ? [entry.currency] : given,
          entryType: frozen ? entry.entryType : entryType,
          ...(needsApproval ? { reason: reason.trim() } : {}),
        });
      })}
    >
      {needsApproval ? null : (
        <div className="callout">
          <span>{t(COPY.audited)}</span>
        </div>
      )}

      {frozen ? (
        <>
          <FrozenField label={COPY.entryType} value={entry.entryType} reason={COPY.frozen} />
          <FrozenField
            label={COPY.customer}
            value={
              entry.customerName
                ? customerLabel(entry.customerName, entry.customerId)
                : entry.customerId
            }
            reason={COPY.frozen}
          />
          {/* The asset(s) of this account: the section that adds and removes them, in place of a
              single frozen currency. */}
          {assetsSection ?? (
            <FrozenField label={COPY.currency} value={entry.currency} reason={COPY.frozen} />
          )}
          {entry.address ? (
            <FrozenField label={COPY.address} value={entry.address} reason={COPY.frozen} />
          ) : null}
          {entry.network ? (
            <FrozenField label={COPY.network} value={entry.network} reason={COPY.frozen} />
          ) : null}
          {entry.tag ? (
            <FrozenField label={COPY.tag} value={entry.tag} reason={COPY.frozen} />
          ) : null}
          {entry.institutionCode ? (
            <FrozenField
              label={INSTITUTION_CODE_LABEL}
              value={entry.institutionCode}
              reason={COPY.frozen}
            />
          ) : null}
          {entry.accountNumber ? (
            <FrozenField
              label={ACCOUNT_NUMBER_LABEL}
              value={entry.accountNumber}
              reason={COPY.frozen}
            />
          ) : null}
        </>
      ) : (
        <>
          {/* The prototype's segmented control (.seg). Only on a NEW entry: on an edit form
              the type is frozen and renders as text above. */}
          <div className="fg">
            <span className="flabel" id="wl-type-label">
              {t(COPY.entryType)}
            </span>
            <div className="seg" role="radiogroup" aria-labelledby="wl-type-label">
              <button
                type="button"
                role="radio"
                aria-checked={entryType === 'BANK'}
                onClick={() => setEntryType('BANK')}
              >
                {t(COPY.bank)}
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={entryType === 'CRYPTO'}
                onClick={() => setEntryType('CRYPTO')}
              >
                {t(COPY.crypto)}
              </button>
            </div>
          </div>
        </>
      )}

      {frozen ? null : (
        <>
          {/*
        A picker, not a text box. The API takes `@IsUUID()`, and the only identifier an operator
        knows is the name — so typing got them a 400 about a malformed UUID, and typing a
        plausible id would attach the account to whichever customer owns it. This entry decides
        where a deposit is credited, so there is no safe way to guess here.
      */}
          <FormField label={COPY.customer} htmlFor="customerId" required error={err('customerId')}>
            <select id="customerId" {...register('customerId')}>
              <option value="">{t(COPY.customerPick)}</option>
              {customers.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </FormField>
        </>
      )}

      <FormField
        label={COPY.label}
        hint={COPY.labelHint}
        htmlFor="label"
        required
        error={err('label')}
      >
        <input id="label" autoComplete="off" {...register('label')} />
      </FormField>

      {frozen ? null : (
        <FormField
          label={COPY.assets}
          hint={COPY.assetsHint}
          htmlFor="asset-0"
          required
          error={assetsError ?? undefined}
        >
          <div style={{ display: 'grid', gap: 6 }}>
            {assets.map((a, i) => (
              <div key={i} style={{ display: 'flex', gap: 8 }}>
                <input
                  id={`asset-${i}`}
                  aria-label={`${t(COPY.assets)} ${i + 1}`}
                  autoComplete="off"
                  className="mono"
                  style={{ flex: 1 }}
                  placeholder={t(COPY.assetPlaceholder)}
                  value={a}
                  onChange={(e) => setAssets(assets.map((x, j) => (j === i ? e.target.value : x)))}
                />
                <button
                  type="button"
                  className="btn"
                  disabled={assets.length === 1}
                  onClick={() => setAssets(assets.filter((_, j) => j !== i))}
                >
                  {t(COPY.removeAsset)}
                </button>
              </div>
            ))}
            <div>
              <button type="button" className="btn" onClick={() => setAssets([...assets, ''])}>
                {t(COPY.addAsset)}
              </button>
            </div>
          </div>
        </FormField>
      )}

      {entryType === 'BANK' ? (
        // An existing entry's account is frozen text above; only a new one asks for it.
        frozen ? null : (
          <AccountFields
            names={{ institution: 'institutionCode', account: 'accountNumber' }}
            register={register as unknown as UseFormRegister<Record<string, unknown>>}
            errors={errors as FieldErrors}
          />
        )
      ) : frozen ? null : (
        <>
          <FormField label={COPY.address} htmlFor="address" required error={err('address')}>
            <input id="address" autoComplete="off" className="mono" {...register('address')} />
          </FormField>
          <FormField label={COPY.network} htmlFor="network" required error={err('network')}>
            <input id="network" autoComplete="off" {...register('network')} />
          </FormField>
          <FormField label={COPY.tag} htmlFor="tag">
            <input id="tag" autoComplete="off" {...register('tag')} />
          </FormField>
        </>
      )}

      <FormField label={COPY.note} htmlFor="wl-note">
        <textarea id="wl-note" rows={2} {...register('note')} />
      </FormField>

      {needsApproval ? (
        <ApprovalField
          idPrefix="whitelist"
          value={reason}
          onChange={setReason}
          missing={reasonMissing}
        />
      ) : null}

      <button type="submit" className="btn primary">
        {t(needsApproval ? COPY.submitForApproval : COPY.save)}
      </button>
    </form>
  );
}
