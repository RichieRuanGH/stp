import type { AccountEvent } from '@stp/rooroo-ex-client';
import { depositDisagreement, sameDecimal, withdrawalDisagreement } from './event-agreement';

function event(over: Partial<AccountEvent> = {}): AccountEvent {
  return {
    eventType: 'Deposit',
    transactionId: '1',
    ticket: null,
    externalTransactionId: 'E',
    notes: null,
    user: null,
    createdDate: new Date(0),
    amount: '250.5',
    balance: '-250.5',
    currency: 'AUD',
    ...over,
  };
}

describe('sameDecimal', () => {
  it('ignores trailing zeros and a leading plus', () => {
    expect(sameDecimal('1.50', '1.5')).toBe(true);
    expect(sameDecimal('100.0', '100')).toBe(true);
    expect(sameDecimal('+3', '3.000')).toBe(true);
  });

  it('treats -0 as 0', () => {
    expect(sameDecimal('-0.00', '0')).toBe(true);
  });

  it('tells different numbers apart, including a different sign', () => {
    expect(sameDecimal('1.5', '1.51')).toBe(false);
    expect(sameDecimal('-1', '1')).toBe(false);
    expect(sameDecimal('0.000000000000000001', '0')).toBe(false);
  });
});

describe('depositDisagreement', () => {
  const sent = { currency: 'AUD', amount: '250.50' };

  it('is null when type, currency and amount agree', () => {
    expect(depositDisagreement(event(), sent)).toBeNull();
  });

  it('names a different type, currency or amount', () => {
    expect(depositDisagreement(event({ eventType: 'Withdraw' }), sent)).toMatch(/Withdraw/);
    expect(depositDisagreement(event({ currency: 'USD' }), sent)).toMatch(/currency is USD/);
    expect(depositDisagreement(event({ amount: '250.6' }), sent)).toMatch(/amount is 250.6/);
  });
});

describe('withdrawalDisagreement', () => {
  const order = { currency: 'ETH', amount: '1' };

  it('expects the order amount made negative', () => {
    expect(
      withdrawalDisagreement(
        event({ eventType: 'Withdraw', currency: 'ETH', amount: '-1.0' }),
        order,
      ),
    ).toBeNull();
  });

  it('names a positive amount, a different currency or the wrong type', () => {
    const base = { eventType: 'Withdraw', currency: 'ETH', amount: '-1' } as const;
    expect(withdrawalDisagreement(event({ ...base, amount: '1' }), order)).toMatch(/amount is 1/);
    expect(withdrawalDisagreement(event({ ...base, currency: 'BTC' }), order)).toMatch(
      /currency is BTC/,
    );
    expect(withdrawalDisagreement(event({ ...base, eventType: 'Deposit' }), order)).toMatch(
      /Deposit/,
    );
  });
});
