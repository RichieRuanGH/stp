import type { ZaiVirtualAccount } from '@stp/zai-client';
import { pickVirtualAccount, readBpay, userFacts } from './zai-link.service';
import { receivingBlock } from './zai-receiving';

describe('receivingBlock: who may be paid into', () => {
  it('allows only an approved user that is not on hold', () => {
    expect(receivingBlock('approved', false)).toBeNull();
  });

  it.each(['pending', 'pending_check', 'approved_kyc_check'])('blocks %s', (state) => {
    expect(receivingBlock(state, false)).toMatch(new RegExp(state));
  });

  it('blocks an approved user that is on hold', () => {
    expect(receivingBlock('approved', true)).toMatch(/hold/);
  });

  it('blocks when the state or the hold flag has not been read', () => {
    expect(receivingBlock(null, false)).toMatch(/not been read/);
    expect(receivingBlock('approved', null)).toMatch(/not been read/);
    expect(receivingBlock(undefined, undefined)).toMatch(/not been read/);
  });
});

describe('pickVirtualAccount', () => {
  const va = (id: string, status: ZaiVirtualAccount['status']): ZaiVirtualAccount => ({
    id,
    status,
    routing_number: '803320',
    account_number: '123456789',
    currency: 'AUD',
    wallet_account_id: 'w1',
  });

  it('prefers the active one, then one still activating', () => {
    expect(pickVirtualAccount([va('a', 'pending_activation'), va('b', 'active')])?.id).toBe('b');
    expect(pickVirtualAccount([va('a', 'closed'), va('b', 'pending_activation')])?.id).toBe('b');
  });

  it('ignores accounts that cannot receive, so a new one can be made', () => {
    expect(pickVirtualAccount([va('a', 'closed'), va('b', 'activation_failed')])).toBeNull();
    expect(pickVirtualAccount([])).toBeNull();
    expect(pickVirtualAccount(undefined)).toBeNull();
  });
});

describe('readBpay', () => {
  it('reads the details as Zai answers (checked against pre-live)', () => {
    expect(
      readBpay({
        wallet_accounts: {
          id: 'w1',
          bpay_details: {
            biller_code: '230680',
            reference: '12345678901',
            amount: '$1.00',
            currency: 'AUD',
          },
        },
      }),
    ).toEqual({ billerCode: '230680', crn: '12345678901' });
  });

  it('gives nulls when they are not there', () => {
    expect(readBpay({})).toEqual({ billerCode: null, crn: null });
    expect(readBpay({ wallet_accounts: { id: 'w1' } })).toEqual({ billerCode: null, crn: null });
  });
});

describe('userFacts', () => {
  it('joins the name and keeps the state and hold flag', () => {
    expect(
      userFacts({
        id: 'u1',
        first_name: 'Ada',
        last_name: 'Lovelace',
        email: 'ada@example.com',
        verification_state: 'approved',
        held_state: false,
      }),
    ).toEqual({
      id: 'u1',
      name: 'Ada Lovelace',
      email: 'ada@example.com',
      verificationState: 'approved',
      heldState: false,
    });
  });

  it('leaves a missing hold flag unknown rather than false', () => {
    expect(userFacts({ id: 'u2' }).heldState).toBeNull();
    expect(userFacts({ id: 'u2' }).name).toBeNull();
  });
});
