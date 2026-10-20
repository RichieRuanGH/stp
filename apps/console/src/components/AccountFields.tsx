import {
  ACCOUNT_NUMBER_HINT,
  ACCOUNT_NUMBER_LABEL,
  INSTITUTION_CODE_HINT,
  INSTITUTION_CODE_LABEL,
} from '@stp/shared';
import type { FieldErrors, UseFormRegister } from 'react-hook-form';
import { FormField } from './FormField';

/**
 * The two inputs that identify a bank account: the institution code and the account number.
 *
 * One account shape for every region, so there is nothing to choose first and nothing that
 * changes with a country (decided 2026-10-12). The values are sent as typed; the database
 * removes spaces and dashes and upper-cases them, for the whitelist and for deposits alike.
 *
 * `names` says which form fields these are: a whitelist entry's are `institutionCode` and
 * `accountNumber`, a manual deposit's sender's are `senderInstitutionCode` and
 * `senderAccountNumber`.
 */
export function AccountFields({
  names,
  register,
  errors,
  idPrefix = 'af',
}: {
  readonly names: { readonly institution: string; readonly account: string };
  // The two forms have different shapes, so the generic is deliberately loose here; the zod
  // schemas in lib/account-schema.ts are what actually type the values.
  readonly register: UseFormRegister<Record<string, unknown>>;
  readonly errors: FieldErrors;
  readonly idPrefix?: string;
}) {
  const message = (name: string) =>
    (errors as Record<string, { message?: string } | undefined>)[name]?.message;

  return (
    <fieldset className="acct">
      <FormField
        htmlFor={`${idPrefix}-institution`}
        label={INSTITUTION_CODE_LABEL}
        hint={INSTITUTION_CODE_HINT}
        required
        error={message(names.institution)}
      >
        <input
          id={`${idPrefix}-institution`}
          autoComplete="off"
          className="mono"
          {...register(names.institution)}
        />
      </FormField>
      <FormField
        htmlFor={`${idPrefix}-account`}
        label={ACCOUNT_NUMBER_LABEL}
        hint={ACCOUNT_NUMBER_HINT}
        required
        error={message(names.account)}
      >
        <input
          id={`${idPrefix}-account`}
          autoComplete="off"
          className="mono"
          {...register(names.account)}
        />
      </FormField>
    </fieldset>
  );
}
