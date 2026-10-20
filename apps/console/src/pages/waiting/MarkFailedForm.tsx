import { zodResolver } from '@hookform/resolvers/zod';
import { useMemo } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { useT } from '../../app/lang-state';
import { FormField } from '../../components/FormField';

const COPY = {
  reason: { en: 'Reason', zh: '原因' },
  hint: {
    en: 'Required. Recorded in the audit log and shown on the deposit.',
    zh: '必填。记录到审计日志，并显示在该笔入金上。',
  },
  required: {
    en: 'A reason is required to mark a deposit failed',
    zh: '标记为失败必须填写原因',
  },
  submit: { en: 'Mark failed', zh: '标记为失败' },
  cancel: { en: 'Cancel', zh: '取消' },
} as const;

type Values = { reason: string };

/**
 * `decisions.md` §5: marking a deposit failed needs NO approval, but a REASON IS REQUIRED.
 * FAILED is the rare, operator-chosen terminal state, so the reason is the only record of
 * why — an empty one makes the audit trail useless.
 */
export function MarkFailedForm({
  onSubmit,
  onCancel,
}: {
  readonly onSubmit: (reason: string) => void;
  /** When given, Cancel sits beside the submit button, the same size. */
  readonly onCancel?: (() => void) | undefined;
}) {
  const t = useT();

  const schema = useMemo(
    () => z.object({ reason: z.string().trim().min(1, t(COPY.required)) }),
    [t],
  );

  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<Values>({ resolver: zodResolver(schema) });

  return (
    <form onSubmit={handleSubmit((v) => onSubmit(v.reason.trim()))}>
      <FormField
        label={COPY.reason}
        hint={COPY.hint}
        htmlFor="fail-reason"
        required
        error={errors.reason?.message}
      >
        <textarea id="fail-reason" rows={3} {...register('reason')} />
      </FormField>
      <div className="btnrow">
        <button type="submit" className="btn dangerb">
          {t(COPY.submit)}
        </button>
        {onCancel ? (
          <button type="button" className="btn" onClick={onCancel}>
            {t(COPY.cancel)}
          </button>
        ) : null}
      </div>
    </form>
  );
}
