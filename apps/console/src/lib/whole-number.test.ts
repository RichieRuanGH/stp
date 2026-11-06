import { describe, expect, it } from 'vitest';
import { wholeNumber } from './whole-number';

describe('wholeNumber', () => {
  it('reads digits, with the spaces a form leaves around them', () => {
    expect(wholeNumber('15')).toBe(15);
    expect(wholeNumber(' 30 ')).toBe(30);
  });

  it('gives NaN for anything that is not plain digits, for the API to refuse', () => {
    for (const bad of ['', 'abc', '1.5', '-3', '1e3', '12 34']) {
      expect(Number.isNaN(wholeNumber(bad)), bad).toBe(true);
    }
  });

  it('gives NaN for a number too long to be a setting, rather than a rounded one', () => {
    expect(Number.isNaN(wholeNumber('12345678901234567890'))).toBe(true);
  });
});
