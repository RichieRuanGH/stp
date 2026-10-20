import { describe, expect, it } from 'vitest';
import { AMOUNT_PATTERN, isPositiveAmount, isValidAmount } from './amount';

describe('isValidAmount', () => {
  it('accepts the shapes an operator or a channel actually sends', () => {
    for (const ok of ['0', '1', '250.50', '12400.00', '0.000000000000000001', '1'.repeat(20)]) {
      expect(isValidAmount(ok), ok).toBe(true);
    }
  });

  it('rejects scientific notation rather than interpreting it', () => {
    // '1e3' only means a thousand once you have decided to parse it as a float.
    for (const bad of ['1e3', '1E3', '1e-3']) {
      expect(isValidAmount(bad), bad).toBe(false);
    }
  });

  it('rejects separators, because they mean different things in different places', () => {
    // '1,000' is a thousand in English and one in several other conventions.
    for (const bad of ['1,000', '1 000', "1'000", '1.000,50']) {
      expect(isValidAmount(bad), bad).toBe(false);
    }
  });

  it('rejects a leading zero, which reads as a typo or a truncated paste', () => {
    for (const bad of ['01', '007.50', '0012']) {
      expect(isValidAmount(bad), bad).toBe(false);
    }
  });

  it('rejects signs, blanks and non-numbers', () => {
    for (const bad of ['-1', '+1', '', ' ', '250.', '.50', 'abc', '1.2.3', 'NaN', 'Infinity']) {
      expect(isValidAmount(bad), bad).toBe(false);
    }
  });

  it('rejects more precision than numeric(38,18) can hold', () => {
    expect(isValidAmount('0.0000000000000000001')).toBe(false); // 19 decimals
    expect(isValidAmount('0.000000000000000001')).toBe(true); // 18
    expect(isValidAmount('1'.repeat(21))).toBe(false); // 21 integer digits
  });

  it('rejects a value that only looks right to a float parser', () => {
    // These all survive Number() and would be accepted by any check that used it.
    for (const bad of ['0x10', '1_000', '.0', '1.']) {
      expect(isValidAmount(bad), bad).toBe(false);
    }
  });
});

describe('isPositiveAmount', () => {
  it('rejects zero in every spelling the pattern allows', () => {
    // A deposit of zero is not a deposit, and '0.000' passes the pattern.
    for (const zero of ['0', '0.0', '0.000000000000000000']) {
      expect(isPositiveAmount(zero), zero).toBe(false);
    }
  });

  it('accepts the smallest amount the column can hold', () => {
    expect(isPositiveAmount('0.000000000000000001')).toBe(true);
  });

  it('accepts an amount far beyond what a JavaScript number holds exactly', () => {
    // 20 integer digits: Number() would round this, so the check must not use it.
    expect(isPositiveAmount('99999999999999999999.999999999999999999')).toBe(true);
  });

  it('rejects anything the format check already rejected', () => {
    expect(isPositiveAmount('1e3')).toBe(false);
    expect(isPositiveAmount('-5')).toBe(false);
  });
});

describe('AMOUNT_PATTERN', () => {
  it('is exported for schema builders that need the regex itself', () => {
    // react-hook-form and zod take the pattern directly.
    expect(AMOUNT_PATTERN.test('250.50')).toBe(true);
  });

  it('has no global flag, so repeated tests do not alternate', () => {
    // A /g regex keeps lastIndex between calls and returns false every other time.
    expect(AMOUNT_PATTERN.global).toBe(false);
    expect(AMOUNT_PATTERN.test('1')).toBe(true);
    expect(AMOUNT_PATTERN.test('1')).toBe(true);
  });
});
