import { b, type Bilingual } from './i18n/types';

/**
 * A fiat bank account, wherever in the world: the institution it is held at, and the account
 * number at that institution.
 *
 * Every region settles through one system, so there is no list of account "formats" any more
 * (decided 2026-10-12): a BSB, a sort code, a routing number and a BIC are all just an
 * institution code, and an IBAN fits in the account number. The database is the authority on
 * both rules and on normalising them (`customer.check_account_parts`); these copies exist so a
 * form can say what is wrong before the request is sent. A test compares them with the
 * database's, because the console's SWIFT_ACCOUNT pattern once drifted from it and accepted
 * numbers the column refused.
 *
 * What this module never does is decide whether two accounts are the same — the database does
 * that, with the same functions on both sides — and nothing here is sent back normalised: the
 * console sends what was typed.
 */

/** Letters and digits, 3 to 11: a BSB or sort code is 6, a routing number 9, a BIC 8 or 11. */
export const INSTITUTION_CODE_PATTERN = /^[A-Z0-9]{3,11}$/;

/** Letters and digits, 4 to 34: a domestic account number, or a whole IBAN. */
export const ACCOUNT_NUMBER_PATTERN = /^[A-Z0-9]{4,34}$/;

/**
 * The form the patterns apply to: letters and digits only, upper case. The same thing
 * `customer.normalise_account_part` does, so a value that passes here passes there.
 *
 * In the database's order: strip first, then upper-case. Upper-casing first would turn `ß` into
 * `SS` and a dotless `ı` into `I`, letters the database has already discarded.
 */
export function normaliseAccountPart(value: string): string {
  return value.replace(/[^A-Za-z0-9]+/g, '').toUpperCase();
}

export const INSTITUTION_CODE_LABEL: Bilingual = b('Institution code', '机构号');
export const ACCOUNT_NUMBER_LABEL: Bilingual = b('Account number', '账号');

export const INSTITUTION_CODE_HINT: Bilingual = b(
  'Bank or institution identifier: BSB, sort code, routing number or BIC. Spaces and dashes are ignored.',
  '银行或机构标识：BSB、Sort code、Routing number 或 BIC。空格和连字符会被忽略。',
);
export const ACCOUNT_NUMBER_HINT: Bilingual = b(
  'Letters and digits, 4 to 34. An IBAN goes here whole. Spaces and dashes are ignored.',
  '4 到 34 位字母或数字，IBAN 整体填入。空格和连字符会被忽略。',
);

export const INSTITUTION_CODE_INVALID: Bilingual = b(
  'Use 3 to 11 letters or digits',
  '请使用 3 到 11 位字母或数字',
);
export const ACCOUNT_NUMBER_INVALID: Bilingual = b(
  'Use 4 to 34 letters or digits',
  '请使用 4 到 34 位字母或数字',
);
