import { compareDecimal, subtractDecimal, sumDecimals, withdrawable } from './withdrawal-amounts';

describe('compareDecimal', () => {
  it('ignores trailing zeros and a missing fraction', () => {
    expect(compareDecimal('10', '10.000')).toBe(0);
    expect(compareDecimal('0.50', '0.5')).toBe(0);
  });

  it('sees one unit of the eighteenth decimal, which a float would round away', () => {
    expect(compareDecimal('0.000000000000000001', '0')).toBe(1);
    expect(compareDecimal('100.000000000000000001', '100')).toBe(1);
    expect(compareDecimal('100', '100.000000000000000001')).toBe(-1);
  });

  it('orders negatives below positives', () => {
    expect(compareDecimal('-1', '0')).toBe(-1);
    expect(compareDecimal('-1', '-2')).toBe(1);
  });

  it('refuses text that is not a plain decimal', () => {
    expect(() => compareDecimal('1e3', '1')).toThrow();
    expect(() => compareDecimal('', '1')).toThrow();
  });
});

describe('subtractDecimal', () => {
  it('subtracts with the fraction kept exactly', () => {
    expect(subtractDecimal('100.50', '0.25')).toBe('100.25');
    expect(subtractDecimal('0.3', '0.1')).toBe('0.2');
  });

  it('can go negative and trims trailing zeros', () => {
    expect(subtractDecimal('1', '2')).toBe('-1');
    expect(subtractDecimal('5.000', '5')).toBe('0');
  });
});

describe('sumDecimals', () => {
  it('is zero for nothing and exact for fractions', () => {
    expect(sumDecimals([])).toBe('0');
    expect(sumDecimals(['0.1', '0.2'])).toBe('0.3');
  });
});

describe('withdrawable', () => {
  it('is what RooRooEx offers less what is already reserved', () => {
    expect(withdrawable('100', '30.5')).toBe('69.5');
  });

  it('is zero, never negative, when more is reserved than is available', () => {
    expect(withdrawable('100', '100')).toBe('0');
    expect(withdrawable('50', '80')).toBe('0');
  });

  it('lets an amount equal to the withdrawable figure through and refuses one unit more', () => {
    const w = withdrawable('250.123456789012345678', '0.000000000000000008');
    expect(compareDecimal('250.12345678901234567', w)).toBe(0);
    expect(compareDecimal('250.123456789012345671', w)).toBe(1);
  });
});
