import {
  ACCOUNT_NUMBER_INVALID,
  ACCOUNT_NUMBER_LABEL,
  ACCOUNT_NUMBER_PATTERN,
  INSTITUTION_CODE_INVALID,
  INSTITUTION_CODE_LABEL,
  INSTITUTION_CODE_PATTERN,
  normaliseAccountPart,
  type Bilingual,
} from '@stp/shared';
import { z } from 'zod';

/** Resolves a bilingual message. Pages pass `useT()`; the default is English. */
export type Translate = (v: Bilingual) => string;
export const english: Translate = (v) => v.en;

function part(
  label: Bilingual,
  pattern: RegExp,
  invalid: Bilingual,
  t: Translate,
): z.ZodType<string> {
  return z.string().superRefine((typed, ctx) => {
    const value = normaliseAccountPart(typed);
    if (!value) {
      ctx.addIssue({
        code: 'custom',
        message: t({ en: `${label.en} is required`, zh: `请填写${label.zh}` }),
      });
    } else if (!pattern.test(value)) {
      ctx.addIssue({ code: 'custom', message: t(invalid) });
    }
  });
}

/**
 * A bank account's two parts, checked the way the database will check them: spaces and dashes
 * ignored, letters upper-cased, then the length and the characters. The database is the
 * authority (`customer.check_account_parts`) and explains itself if the two ever disagree; this
 * is so a mistake shows under the input before Save is pressed.
 *
 * Shared by the manual-entry form and the whitelist form, because two forms judging the same
 * rule differently is a real bug source.
 */
export const institutionCodeSchemaFor = (t: Translate = english) =>
  part(INSTITUTION_CODE_LABEL, INSTITUTION_CODE_PATTERN, INSTITUTION_CODE_INVALID, t);
export const accountNumberSchemaFor = (t: Translate = english) =>
  part(ACCOUNT_NUMBER_LABEL, ACCOUNT_NUMBER_PATTERN, ACCOUNT_NUMBER_INVALID, t);
