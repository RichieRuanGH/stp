import { describe, expect, it } from 'vitest';
import { compareDecimal, isPlainDecimal } from './decimal';

describe('compareDecimal', () => {
  it('ignores trailing zeros', () => {
    expect(compareDecimal('10', '10.000')).toBe(0);
  });

  it('sees one unit of the eighteenth decimal, which a float would round away', () => {
    expect(compareDecimal('70.000000000000000001', '70')).toBe(1);
    expect(compareDecimal('70', '70.000000000000000001')).toBe(-1);
  });

  it('refuses text that is not a plain decimal', () => {
    expect(() => compareDecimal('1e3', '1')).toThrow();
    expect(isPlainDecimal('12.50')).toBe(true);
    expect(isPlainDecimal('12,50')).toBe(false);
  });
});
