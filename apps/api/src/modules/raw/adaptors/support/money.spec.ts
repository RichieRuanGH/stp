import { minorUnitsToDecimal } from './money';

describe('minorUnitsToDecimal', () => {
  it.each([
    [100, 'AUD', '1.00'],
    [5, 'AUD', '0.05'],
    [12345, 'AUD', '123.45'],
    [10000000, 'AUD', '100000.00'],
    ['250', 'aud', '2.50'],
    [' 250 ', 'AUD', '2.50'],
  ])('converts %p %s to %s', (amount, currency, expected) => {
    expect(minorUnitsToDecimal(amount, currency)).toBe(expected);
  });

  it.each([
    [0, 'AUD'],
    [-5, 'AUD'],
    [1.5, 'AUD'],
    ['007', 'AUD'],
    ['1.50', 'AUD'],
    ['', 'AUD'],
    [null, 'AUD'],
    [undefined, 'AUD'],
    [{}, 'AUD'],
    [Number.NaN, 'AUD'],
    [Number.POSITIVE_INFINITY, 'AUD'],
    [Number.MAX_SAFE_INTEGER + 2, 'AUD'],
    [100, 'XYZ'],
    [100, ''],
  ])('refuses %p in %p', (amount, currency) => {
    expect(minorUnitsToDecimal(amount, currency)).toBeNull();
  });

  it('keeps a whole decimal string for a larger amount than a number can hold', () => {
    expect(minorUnitsToDecimal('900719925474099312', 'AUD')).toBe('9007199254740993.12');
  });
});
