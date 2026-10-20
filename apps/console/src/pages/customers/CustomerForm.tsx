import { zodResolver } from '@hookform/resolvers/zod';
import { useMemo, useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import type { Customer } from '../../api/types';
import { useT } from '../../app/lang-state';
import { ApprovalField } from '../../components/ApprovalField';
import { FormField } from '../../components/FormField';
import { FrozenField } from '../../components/FrozenField';

export type CustomerFormValues = {
  readonly name: string;
  /** Where the customer is located on RooRooEx. Never empty: a customer must be creditable. */
  readonly ledgerProvider: string;
  readonly ledgerCptyOrg: string;
  readonly ledgerCptyAccount: string;
  readonly note: string | null;
  /** Why — present only when the change has to be approved by a second person. */
  readonly reason?: string | undefined;
};

/** One part of the location, as the API accepts it: `/` and spaces are never allowed. */
const LEDGER_PART = /^[A-Za-z0-9_.-]{1,64}$/;

const COPY = {
  name: { en: 'Customer name', zh: '客户名称' },
  nameRequired: { en: 'Customer name is required', zh: '请输入客户名称' },
  locate: {
    en: 'How this customer is found on RooRooEx (Integral). Three fields together; all are required. A customer is one legal entity: the account every credit and debit is made to.',
    zh: '该客户在 RooRooEx（Integral）上如何定位：三个字段共同确定，均为必填。一个客户就是一个法人实体（Legal Entity）：所有上分、下分都指向这个账户。',
  },
  provider: { en: 'Provider (our organisation)', zh: 'Provider（我方机构）' },
  providerHint: {
    en: 'The organisation that provides the exchange service, i.e. us. The same for every customer, so it is filled in for you.',
    zh: '提供交易所服务的机构，即我方。对所有客户都相同，因此已自动填入。',
  },
  cptyOrg: { en: 'Customer organisation (cptyOrg)', zh: '客户组织（cptyOrg）' },
  cptyOrgHint: {
    en: "The customer's own organisation, e.g. ROOROO. One organisation can have several legal entities; each legal entity is a separate customer here.",
    zh: '客户方的组织名称，例如 ROOROO。一个组织下可以有多个法人实体；在这里每个法人实体是一个独立的客户。',
  },
  cptyAccount: { en: 'Legal entity / account (cptyAccount)', zh: '法人实体 / 账户（cptyAccount）' },
  cptyAccountHint: {
    en: 'The finest level: it holds the balances in different assets. Every credit and debit must name this account, e.g. UATTEST1.',
    zh: '最细的级别，持有不同资产的余额。所有上分、下分都必须指定到这个账户，例如 UATTEST1。',
  },
  ledgerInvalid: {
    en: 'Use 1 to 64 letters, digits, dot, dash or underscore',
    zh: '请使用 1 到 64 位字母、数字、点、短横线或下划线',
  },
  ledgerFrozen: {
    en: 'Cannot be changed once deposits have been matched to this customer.',
    zh: '一旦有入金匹配到该客户，这三项就不能再修改。',
  },
  note: { en: 'Note', zh: '备注' },
  noteHint: {
    en: 'Free text. The only extra field on a customer.',
    zh: '自由文本。客户唯一的附加字段。',
  },
  customerId: { en: 'Customer ID', zh: '客户 ID' },
  idFrozen: { en: 'Assigned by the system. Never edited.', zh: '由系统分配，不可修改。' },
  /**
   * NOT an approval promise. `iam.approval_policy` seeds CUSTOMER_CREATE and CUSTOMER_UPDATE
   * as LOG_ONLY: the change saves immediately, and the only record is `audit.event_log`. Dual
   * approval is a later sprint (Richie, 2026-10-07). The prototype's wording promised a
   * second operator, which would have the operator rely on a review that never happens.
   */
  audited: {
    en: 'This change takes effect immediately and is recorded in the audit log under your name.',
    zh: '该修改立即生效，并以你的名义记入审计日志。',
  },
  save: { en: 'Save', zh: '保存' },
  submitForApproval: { en: 'Submit for approval', zh: '提交审批' },
} as const;

type Values = {
  name: string;
  ledgerProvider: string;
  ledgerCptyOrg: string;
  ledgerCptyAccount: string;
  note: string;
};

/**
 * `decisions.md` §5: "Customer has one extra free-text field: note." One field, free text —
 * not a tag list, not a second comment box. A test asserts there is exactly one textarea.
 *
 * The customer is identified by `customerId` alone. What locates it on RooRooEx is the three
 * fields under "how this customer is found", all required together.
 */
export function CustomerForm({
  mode,
  customer,
  defaultProvider,
  needsApproval = false,
  onSubmit,
}: {
  readonly mode: 'create' | 'edit';
  readonly customer?: Customer | undefined;
  /** Our own organisation, offered as the provider of a new customer. */
  readonly defaultProvider?: string | null | undefined;
  /** True when saving only asks for the change: a second person has to approve it. */
  readonly needsApproval?: boolean;
  readonly onSubmit: (values: CustomerFormValues) => void;
}) {
  const t = useT();
  const [reason, setReason] = useState('');
  const [reasonMissing, setReasonMissing] = useState(false);

  const schema = useMemo(
    () =>
      z.object({
        name: z.string().trim().min(1, t(COPY.nameRequired)),
        ledgerProvider: z.string().trim().regex(LEDGER_PART, t(COPY.ledgerInvalid)),
        ledgerCptyOrg: z.string().trim().regex(LEDGER_PART, t(COPY.ledgerInvalid)),
        ledgerCptyAccount: z.string().trim().regex(LEDGER_PART, t(COPY.ledgerInvalid)),
        note: z.string().trim(),
      }),
    [t],
  );

  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: {
      name: customer?.name ?? '',
      // A new customer is offered our own organisation; an existing one shows what it has.
      ledgerProvider: customer?.ledgerProvider ?? defaultProvider ?? '',
      ledgerCptyOrg: customer?.ledgerCptyOrg ?? '',
      ledgerCptyAccount: customer?.ledgerCptyAccount ?? '',
      note: customer?.note ?? '',
    },
  });

  return (
    <form
      className="form"
      noValidate
      onSubmit={handleSubmit((v) => {
        if (needsApproval && !reason.trim()) {
          setReasonMissing(true);
          return;
        }
        onSubmit({
          ...(needsApproval ? { reason: reason.trim() } : {}),
          name: v.name.trim(),
          ledgerProvider: v.ledgerProvider.trim(),
          ledgerCptyOrg: v.ledgerCptyOrg.trim(),
          ledgerCptyAccount: v.ledgerCptyAccount.trim(),
          // Empty means "no note", which is null, not "".
          note: v.note.trim() || null,
        });
      })}
    >
      {needsApproval ? null : (
        <div className="callout">
          <span>{t(COPY.audited)}</span>
        </div>
      )}

      {mode === 'edit' && customer ? (
        <FrozenField label={COPY.customerId} value={customer.customerId} reason={COPY.idFrozen} />
      ) : null}

      <FormField label={COPY.name} htmlFor="name" required error={errors.name?.message}>
        <input id="name" autoComplete="off" {...register('name')} />
      </FormField>

      <p className="note">{t(COPY.locate)}</p>
      {mode === 'edit' ? <p className="note">{t(COPY.ledgerFrozen)}</p> : null}
      {(
        [
          ['ledgerProvider', COPY.provider, COPY.providerHint],
          ['ledgerCptyOrg', COPY.cptyOrg, COPY.cptyOrgHint],
          ['ledgerCptyAccount', COPY.cptyAccount, COPY.cptyAccountHint],
        ] as const
      ).map(([field, label, hint]) => (
        <FormField
          key={field}
          label={label}
          hint={hint}
          htmlFor={field}
          required
          error={errors[field]?.message}
        >
          <input id={field} autoComplete="off" className="mono" {...register(field)} />
        </FormField>
      ))}

      <FormField label={COPY.note} hint={COPY.noteHint} htmlFor="note">
        <textarea id="note" rows={3} {...register('note')} />
      </FormField>

      {needsApproval ? (
        <ApprovalField
          idPrefix="customer"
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
