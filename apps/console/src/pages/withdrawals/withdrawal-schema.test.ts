import { describe, expect, it } from 'vitest';
import type { BalanceFigures } from '../../api/types';
import { exceeds, withdrawableOf, withdrawalSchema } from './withdrawal-schema';

const usd: BalanceFigures = {
  currency: 'USD',
  roorooBalance: '120',
  roorooAvailable: '100',
  reserved: '30',
  withdrawable: '70',
  asOf: '2026-11-05T01:00:00.000Z',
};

describe('exceeds', () => {
  it('lets an amount equal to the withdrawable figure through', () => {
    expect(exceeds('70', 'USD', [usd])).toBe(false);
    expect(exceeds('70.000', 'USD', [usd])).toBe(false);
  });

  it('refuses one unit of the eighteenth decimal more', () => {
    expect(exceeds('70.000000000000000001', 'USD', [usd])).toBe(true);
  });

  it('treats a currency the customer does not hold as zero', () => {
    expect(withdrawableOf('EUR', [usd])).toBe('0');
    expect(exceeds('1', 'EUR', [usd])).toBe(true);
  });

  it('says nothing about an amount or currency not yet filled in', () => {
    expect(exceeds('', 'USD', [usd])).toBe(false);
    expect(exceeds('5', '', [usd])).toBe(false);
    expect(exceeds('abc', 'USD', [usd])).toBe(false);
  });
});

describe('withdrawalSchema', () => {
  const ok = { transactionId: 'WD-1', currency: 'USD', amount: '12.50', note: '' };

  it('accepts a plain entry', () => {
    expect(withdrawalSchema().safeParse(ok).success).toBe(true);
  });

  it.each([
    ['zero', { amount: '0' }],
    ['zero with a fraction', { amount: '0.00' }],
    ['an exponent', { amount: '1e3' }],
    ['a comma', { amount: '12,50' }],
    ['more than 18 decimals', { amount: '1.0000000000000000001' }],
  ])('refuses an amount of %s', (_name, patch) => {
    expect(withdrawalSchema().safeParse({ ...ok, ...patch }).success).toBe(false);
  });

  it('refuses a transaction id RooRooEx would not take, and an empty currency', () => {
    expect(withdrawalSchema().safeParse({ ...ok, transactionId: 'has space' }).success).toBe(false);
    expect(withdrawalSchema().safeParse({ ...ok, currency: '' }).success).toBe(false);
  });
});
