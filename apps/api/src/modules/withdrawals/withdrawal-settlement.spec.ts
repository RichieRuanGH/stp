import type { CallRecord, TransferResult } from '@stp/rooroo-ex-client';
import { settlementOf } from './withdrawal-settlement';

const ledger = { provider: 'P', cptyOrg: 'O', cptyAccount: 'A' };
const calls: readonly CallRecord[] = [];

const confirmed = (currency: string): TransferResult => ({
  outcome: 'CONFIRMED',
  externalTransactionId: 'ext-1',
  calls,
  confirmed: {
    ledger,
    currency,
    amount: '10',
    ticket: null,
    eventId: 'integral-77',
    balance: '90.5',
    available: '80.5',
    occurredAt: null,
    raw: {},
  },
});

describe('settlementOf', () => {
  it('turns a confirmed debit in the requested currency into DONE with the figures Integral gave', () => {
    expect(settlementOf(confirmed('USD'), { currency: 'USD' })).toEqual({
      status: 'DONE',
      roorooTransactionId: 'integral-77',
      balanceAfter: '90.5',
      availableAfter: '80.5',
    });
  });

  it('never calls a debit booked in another currency DONE', () => {
    const s = settlementOf(confirmed('EUR'), { currency: 'USD' });
    expect(s.status).toBe('NEEDS_REVIEW');
    expect(s).toMatchObject({ reason: expect.stringContaining('EUR') });
    expect(s).toMatchObject({ reason: expect.stringContaining('USD') });
  });

  it('turns a refusal into FAILED and says nothing was debited', () => {
    const s = settlementOf(
      { outcome: 'REJECTED', externalTransactionId: 'e', reason: 'refused: nope', calls },
      { currency: 'USD' },
    );
    expect(s.status).toBe('FAILED');
    expect(s).toMatchObject({ reason: expect.stringContaining('not debited') });
  });

  it('turns a transfer that was never sent into FAILED and says nothing was debited', () => {
    const s = settlementOf(
      { outcome: 'NOT_SENT', externalTransactionId: null, reason: 'sign-in failed', calls },
      { currency: 'USD' },
    );
    expect(s.status).toBe('FAILED');
    expect(s).toMatchObject({ reason: expect.stringContaining('not debited') });
  });

  it('holds an accepted-but-unconfirmed debit for review and points at the console', () => {
    const s = settlementOf(
      { outcome: 'APPLIED_UNCONFIRMED', externalTransactionId: 'e', reason: 'no id', calls },
      { currency: 'USD' },
    );
    expect(s.status).toBe('NEEDS_REVIEW');
    expect(s).toMatchObject({ reason: expect.stringContaining('Integral') });
    expect(s).toMatchObject({ reason: expect.stringContaining('resolve') });
  });

  it('holds an unknown outcome for review and says not to enter it again', () => {
    const s = settlementOf(
      { outcome: 'UNKNOWN', externalTransactionId: 'e', reason: 'timeout', calls },
      { currency: 'USD' },
    );
    expect(s.status).toBe('NEEDS_REVIEW');
    expect(s).toMatchObject({ reason: expect.stringContaining('do not enter it again') });
  });
});
