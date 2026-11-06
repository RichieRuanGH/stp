import { ZaiAdaptor } from './zai.adaptor';

const adaptor = new ZaiAdaptor();

/**
 * NPP payin by PayID: the one path where Zai includes the payer's bank details. The shape is the
 * one Zai documents (https://developer.hellozai.com/docs/webhooks); replace with a captured sample
 * once a pre-live run has produced one.
 */
const nppByPayId = () => ({
  transactions: {
    id: '4fe213f0-a4a1-0139-7adf-0a58a9feac03',
    created_at: '2026-10-21T23:50:40.960Z',
    updated_at: '2026-10-21T23:50:40.965Z',
    type: 'deposit',
    type_method: 'npp_payin',
    state: 'successful',
    user_id: 'buyer-1052152410015',
    account_id: '3bf86450-a498-0139-7556-0a58a9feac03',
    account_type: 'wallet_account',
    amount: 12345,
    currency: 'AUD',
    debit_credit: 'credit',
    payin_details: {
      debtor_name: 'Zoë Nguyễn',
      debtor_bsb: '062-000',
      debtor_account: '10482231',
      remittance_information: 'INV-88',
      end_to_end_id: 'E2E1',
    },
  },
});

/** NPP payin to a virtual account's BSB and number: no payer details. */
const nppToVirtualAccount = () => {
  const p = nppByPayId();
  return { transactions: { ...p.transactions, payin_details: null } };
};

/** The transactions object as a plain record, for tests that overwrite a field. */
const mutable = (payload: ReturnType<typeof nppByPayId>) =>
  payload as unknown as { transactions: Record<string, unknown> };

/** The same payload without one field of the transaction. */
const without = (field: string) => ({
  transactions: Object.fromEntries(
    Object.entries(nppByPayId().transactions).filter(([key]) => key !== field),
  ),
});

function converted(payload: unknown) {
  const result = adaptor.convert(payload);
  if (result.outcome !== 'CONVERTED') {
    throw new Error(`expected CONVERTED, got ${JSON.stringify(result)}`);
  }
  return result.message;
}

describe('ZaiAdaptor identity', () => {
  it('is the ZAI channel at version zai-1', () => {
    expect(adaptor.channelCode).toBe('ZAI');
    expect(adaptor.adaptorVersion).toBe('zai-1');
  });
});

describe('ZaiAdaptor: a completed NPP deposit with payer details', () => {
  it('maps every field', () => {
    expect(converted(nppByPayId())).toEqual({
      rail: 'FIAT',
      providerTxnId: '4fe213f0-a4a1-0139-7adf-0a58a9feac03',
      currency: 'AUD',
      amount: '123.45',
      feeAmount: null,
      providerStatus: 'successful',
      occurredAt: new Date('2026-10-21T23:50:40.960Z'),
      senderAccountName: 'Zoë Nguyễn',
      senderInstitutionCode: '062-000',
      senderAccountNumber: '10482231',
      reference: 'INV-88',
      receivingAccount: '3bf86450-a498-0139-7556-0a58a9feac03',
      senderAddress: null,
      network: null,
      txHash: null,
      memoTag: null,
      receivingAddress: null,
      note: null,
    });
  });
});

describe('ZaiAdaptor: a deposit with no payer details', () => {
  it('converts with the sender empty, so matching sends it to Waiting Confirm', () => {
    const m = converted(nppToVirtualAccount());
    expect(m.senderAccountName).toBeNull();
    expect(m.senderInstitutionCode).toBeNull();
    expect(m.senderAccountNumber).toBeNull();
    expect(m.amount).toBe('123.45');
  });

  it('converts a payload with no payin_details key at all (direct credit, BPAY)', () => {
    const p = without('payin_details');
    p.transactions['type_method'] = 'direct_credit';
    expect(converted(p).senderInstitutionCode).toBeNull();
  });

  it('keeps the BSB and account number together or drops both', () => {
    const p = nppByPayId();
    p.transactions.payin_details.debtor_account = '';
    const m = converted(p);
    expect(m.senderInstitutionCode).toBeNull();
    expect(m.senderAccountNumber).toBeNull();
    expect(m.senderAccountName).toBe('Zoë Nguyễn');
  });
});

/**
 * Captured from Zai pre-live on 2026-10-22 (`GET /transactions/:id` after `process_bpay`): a BPAY
 * deposit, the same object a `transactions` webhook carries. There is no `payin_details`.
 */
const capturedBpayDeposit = () => ({
  transactions: {
    id: '83202ba0-affb-013f-fcd6-0a58a9feac03',
    created_at: '2026-10-22T04:03:50.445Z',
    updated_at: '2026-10-22T04:03:50.446Z',
    description: 'Credit of $50.00 to Wallet Account by Debit of $50.00 from BPAY Funding Account',
    payee_name: null,
    reference_id: null,
    type: 'deposit',
    type_method: 'bpay',
    state: 'successful',
    user_id: 'stp-buyer-1022144741',
    user_name: 'Stp Buyer',
    account_id: '42453ea0-aff9-013f-2567-0a58a9feac04',
    account_type: 'wallet_account',
    amount: 5000,
    currency: 'AUD',
    debit_credit: 'credit',
    marketplace: {
      group_name: null,
      name: 'CloudtechX-Dev',
      short_name: null,
      uuid: '59ee85bb-bec3-4fe1-9f9f-ca2157051fb9',
    },
    related: {
      transactions: [
        {
          id: '83202690-affb-013f-801e-0a58a9feac03',
          account_id: null,
          account_type: 'bpay_funding_account',
          user_id: 'stp-buyer-1022144741',
          user_name: 'Stp Buyer',
        },
      ],
    },
    links: {
      self: '/transactions/83202ba0-affb-013f-fcd6-0a58a9feac03',
      npp_payin_transaction_detail: null,
      supplementary_data: null,
    },
  },
});

describe('ZaiAdaptor: a real pre-live BPAY deposit', () => {
  it('converts, with the payer unknown', () => {
    expect(converted(capturedBpayDeposit())).toEqual({
      rail: 'FIAT',
      providerTxnId: '83202ba0-affb-013f-fcd6-0a58a9feac03',
      currency: 'AUD',
      amount: '50.00',
      feeAmount: null,
      providerStatus: 'successful',
      occurredAt: new Date('2026-10-22T04:03:50.445Z'),
      senderAccountName: null,
      senderInstitutionCode: null,
      senderAccountNumber: null,
      reference: null,
      receivingAccount: '42453ea0-aff9-013f-2567-0a58a9feac04',
      senderAddress: null,
      network: null,
      txHash: null,
      memoTag: null,
      receivingAddress: null,
      note: null,
    });
  });
});

describe('ZaiAdaptor: what is not a completed deposit is ignored', () => {
  it.each(['pending', 'failed', 'refunded', 'payment_deposited'])('state %s', (state) => {
    const p = nppByPayId();
    p.transactions.state = state;
    expect(adaptor.convert(p).outcome).toBe('IGNORED');
  });

  it('a payment that is not a deposit', () => {
    const p = nppByPayId();
    p.transactions.type = 'payment';
    expect(adaptor.convert(p).outcome).toBe('IGNORED');
  });

  it.each([
    [{ message: 'Zai callback test' }],
    [{ virtual_accounts: { id: 'x', status: 'active' } }],
    [{}],
  ])('a payload with no transactions object: %j', (payload) => {
    expect(adaptor.convert(payload).outcome).toBe('IGNORED');
  });
});

describe('ZaiAdaptor: what cannot be read is a parse failure, never a throw', () => {
  it.each([[null], [undefined], ['text'], [42], [[]]])('payload %p', (payload) => {
    expect(adaptor.convert(payload).outcome).toBe('PARSE_FAILED');
  });

  it('transactions that is not an object', () => {
    expect(adaptor.convert({ transactions: 'x' }).outcome).toBe('PARSE_FAILED');
  });

  it.each(['id', 'currency', 'amount', 'created_at'])('missing %s', (field) => {
    const result = adaptor.convert(without(field));
    expect(result.outcome).toBe('PARSE_FAILED');
    if (result.outcome === 'PARSE_FAILED') expect(result.errorMessage).toContain(field);
  });

  it('a deposit with no state', () => {
    expect(adaptor.convert(without('state')).outcome).toBe('PARSE_FAILED');
  });

  it('a created_at that is not a date', () => {
    const p = nppByPayId();
    p.transactions.created_at = 'yesterday';
    expect(adaptor.convert(p).outcome).toBe('PARSE_FAILED');
  });
});

describe('ZaiAdaptor: money', () => {
  const withAmount = (amount: unknown, currency = 'AUD') => {
    const p = mutable(nppByPayId());
    p.transactions['amount'] = amount;
    p.transactions['currency'] = currency;
    return adaptor.convert(p);
  };

  it.each([
    [5, '0.05'],
    [100, '1.00'],
    [12345, '123.45'],
  ])('converts %p minor units to %s', (amount, expected) => {
    const r = withAmount(amount);
    expect(r.outcome).toBe('CONVERTED');
    if (r.outcome === 'CONVERTED') expect(r.message.amount).toBe(expected);
  });

  it.each([[0], [-5], [1.5], ['007'], [null], [Number.MAX_SAFE_INTEGER + 2]])(
    'refuses amount %p',
    (amount) => {
      expect(withAmount(amount).outcome).toBe('PARSE_FAILED');
    },
  );

  it('refuses a currency it has no minor-unit rule for, without guessing', () => {
    const r = withAmount(100, 'XYZ');
    expect(r.outcome).toBe('PARSE_FAILED');
    if (r.outcome === 'PARSE_FAILED') expect(r.errorMessage).toContain('currency');
  });

  it('stores the currency as Zai gave it', () => {
    const r = withAmount(100, 'AUD');
    if (r.outcome === 'CONVERTED') expect(r.message.currency).toBe('AUD');
  });
});
