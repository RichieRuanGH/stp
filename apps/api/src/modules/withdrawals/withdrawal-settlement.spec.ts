import type { AccountEvent, CallRecord, TransferResult } from '@stp/rooroo-ex-client';
import type { EventLookup } from '../history-events/transfer-event-lookup.service';
import { settlementFromLookup, settlementOf } from './withdrawal-settlement';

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

describe('settlementFromLookup', () => {
  const order = {
    currency: 'ETH',
    amount: '1',
    externalTransactionId: 'ext-9',
    unknownReason: 'No answer from RooRooEx (mock: no answer)',
  };
  const event = (over: Partial<AccountEvent> = {}): AccountEvent => ({
    eventType: 'Withdraw',
    transactionId: 'integral-500',
    ticket: null,
    externalTransactionId: 'ext-9',
    notes: null,
    user: null,
    createdDate: new Date(0),
    amount: '-1.0',
    balance: '-9',
    currency: 'ETH',
    ...over,
  });
  const evidence = {} as CallRecord;
  const found = (e: AccountEvent): EventLookup => ({
    kind: 'FOUND',
    event: e,
    evidence,
    fromDate: '2026-11-11',
  });

  it("is DONE with the event's transactionId for a matching Withdraw event, and takes no balance from it", () => {
    expect(settlementFromLookup(found(event()), order)).toEqual({
      status: 'DONE',
      roorooTransactionId: 'integral-500',
      balanceAfter: null,
      availableAfter: null,
    });
  });

  it("compares the event's amount with the order's amount made negative", () => {
    const s = settlementFromLookup(found(event({ amount: '1' })), order);
    expect(s).toMatchObject({ status: 'NEEDS_REVIEW' });
    expect(s.status === 'NEEDS_REVIEW' && s.reason).toMatch(/amount is 1, the order's is -1/);
  });

  it('is NEEDS_REVIEW when the currency or the type differs', () => {
    for (const e of [event({ currency: 'BTC' }), event({ eventType: 'Deposit' })]) {
      expect(settlementFromLookup(found(e), order).status).toBe('NEEDS_REVIEW');
    }
  });

  it('is NEEDS_REVIEW, saying no event carries the id, when the events hold none', () => {
    const s = settlementFromLookup({ kind: 'ABSENT', evidence, fromDate: '2026-11-11' }, order);
    expect(s.status === 'NEEDS_REVIEW' && s.reason).toMatch(/none carries externalTransactionId ext-9/);
    expect(s.status === 'NEEDS_REVIEW' && s.reason).toMatch(/do not enter it again/);
  });

  it('is NEEDS_REVIEW, saying the check failed, when the events cannot be read', () => {
    const s = settlementFromLookup({ kind: 'UNAVAILABLE', reason: 'Integral is down' }, order);
    expect(s.status === 'NEEDS_REVIEW' && s.reason).toMatch(/could not be read to check \(Integral is down\)/);
  });
});
