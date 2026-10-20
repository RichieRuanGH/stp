import { describe, expect, it } from 'vitest';
import {
  ACCOUNT_NUMBER_PATTERN,
  INSTITUTION_CODE_PATTERN,
  normaliseAccountPart,
} from './bank-account';

describe('normaliseAccountPart', () => {
  it.each([
    ['062-000', '062000'],
    ['1048 2231', '10482231'],
    ['gb29 nwbk 6016 1331 9268 19', 'GB29NWBK60161331926819'],
    ['  nwbkgb2l ', 'NWBKGB2L'],
  ])('turns %j into %j', (typed, normalised) => {
    expect(normaliseAccountPart(typed)).toBe(normalised);
  });
});

describe('the formats', () => {
  it('accepts the institution identifiers this system settles with', () => {
    // BSB, sort code, ABA routing number, BIC 8 and 11.
    for (const code of ['062000', '601613', '021000021', 'NWBKGB2L', 'NWBKGB2LXXX']) {
      expect(INSTITUTION_CODE_PATTERN.test(code), code).toBe(true);
    }
  });

  it('refuses an institution code outside 3 to 11 letters or digits', () => {
    for (const code of ['12', '123456789012', '062 000', '062-000', '']) {
      expect(INSTITUTION_CODE_PATTERN.test(code), code).toBe(false);
    }
  });

  it('accepts a domestic account number and a whole IBAN', () => {
    for (const n of ['10482231', '1234', 'GB29NWBK60161331926819', 'A'.repeat(34)]) {
      expect(ACCOUNT_NUMBER_PATTERN.test(n), n).toBe(true);
    }
  });

  it('refuses an account number outside 4 to 34 letters or digits', () => {
    for (const n of ['123', 'A'.repeat(35), '1048 2231', '']) {
      expect(ACCOUNT_NUMBER_PATTERN.test(n), n).toBe(false);
    }
  });
});
