import { useT } from '../app/lang-state';
import { FormField } from './FormField';

const COPY = {
  notice: {
    en: 'This change needs a second person to approve it. Nothing changes until they do; it will wait in the Approval queue.',
    zh: '该变更需要第二个人审批。批准之前不会有任何变更，请求会在审批队列中等待。',
  },
  reason: { en: 'Why (for the person who approves)', zh: '原因（给审批人看）' },
  required: { en: 'A reason is required', zh: '请填写原因' },
} as const;

/**
 * What a form shows when the change it is making will only be ASKED for: a plain statement of
 * that, and the reason the approver will read. Not shown at all when the change takes effect at
 * once — the form's own "recorded in the audit log" line says that.
 */
export function ApprovalField({
  idPrefix,
  value,
  onChange,
  missing,
}: {
  readonly idPrefix: string;
  readonly value: string;
  readonly onChange: (v: string) => void;
  /** True after a submit that left the reason empty. */
  readonly missing: boolean;
}) {
  const t = useT();
  const id = `${idPrefix}-reason`;
  return (
    <>
      <div className="callout" role="note">
        <span>{t(COPY.notice)}</span>
      </div>
      {/* An input, not a textarea: the customer form has exactly one textarea, its note. */}
      <FormField
        label={COPY.reason}
        htmlFor={id}
        required
        error={missing && !value.trim() ? t(COPY.required) : undefined}
      >
        <input id={id} value={value} onChange={(e) => onChange(e.target.value)} />
      </FormField>
    </>
  );
}
