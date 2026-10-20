import { ManualAdaptor } from './manual.adaptor';

const adaptor = new ManualAdaptor();

/** The console's fiat manual-entry form, as the operator submitted it. */
const fiat = {
  rail: 'FIAT',
  transactionId: 'TX-100',
  amount: '250.50',
  currency: 'AUD',
  occurredAt: '2026-10-07T01:02:03.000Z',
  senderAccountName: 'Harbour Lane Capital',
  senderInstitutionCode: '062000',
  senderAccountNumber: '10482231',
  receivingAccount: 'OUR-AUD-1',
  reference: 'INV-88',
};

const crypto = {
  rail: 'CRYPTO',
  transactionId: 'TX-200',
  amount: '1000',
  currency: 'USDT_ERC20',
  occurredAt: '2026-10-07T01:02:03.000Z',
  network: 'ethereum',
  txHash: '0xdeadbeef',
  senderAddress: '0xab00000000000000000000000000000000001234',
  memoTag: null,
};

/** When the entry reached the API: a day after the fixtures say the money arrived. */
const RECEIVED = { receivedAt: new Date('2026-10-08T00:00:00.000Z') };

/** Narrows the result for the happy-path assertions. */
function converted(payload: unknown) {
  const result = adaptor.convert(payload, RECEIVED);
  if (result.outcome !== 'CONVERTED') {
    throw new Error(`expected CONVERTED, got ${result.outcome}: ${JSON.stringify(result)}`);
  }
  return result.message;
}

describe('ManualAdaptor', () => {
  it('declares the channel and version it writes onto every deposit', () => {
    expect(adaptor.channelCode).toBe('MANUAL');
    // On the deposit so a later fix can be matched to the rows a build produced. The guide's
    // section 7 recipe names 'manual-1', the first version. manual-2 (2026-10-09) refused future
    // arrival times; manual-3 (2026-10-12) took the sender's bank account as an institution
    // code + an account number. The guide's line still says 'manual-1' and goes back to the
    // design owner.
    expect(adaptor.adaptorVersion).toBe('manual-3');
  });

  it('converts a fiat entry into the unified message', () => {
    const m = converted(fiat);
    expect(m.rail).toBe('FIAT');
    expect(m.providerTxnId).toBe('TX-100');
    expect(m.amount).toBe('250.50');
    expect(m.currency).toBe('AUD');
    expect(m.occurredAt).toEqual(new Date('2026-10-07T01:02:03.000Z'));
    expect(m.senderAccountName).toBe('Harbour Lane Capital');
    // As given: normalising (letters and digits, upper case) is the database's job, so the
    // whitelist and the deposit are normalised by one function.
    expect(m.senderInstitutionCode).toBe('062000');
    expect(m.senderAccountNumber).toBe('10482231');
    expect(m.receivingAccount).toBe('OUR-AUD-1');
    expect(m.reference).toBe('INV-88');
    // Only completed deposits are ever converted, so the status is not a caller's choice.
    expect(m.providerStatus).toBe('COMPLETED');
  });

  it('converts a crypto entry and upper-cases the network', () => {
    // `deposit_transaction_network_check` requires network = upper(network), and the adaptor
    // spec section 3: "Network is stored in upper case so it compares equal to the whitelist."
    const m = converted(crypto);
    expect(m.rail).toBe('CRYPTO');
    expect(m.network).toBe('ETHEREUM');
    expect(m.txHash).toBe('0xdeadbeef');
    expect(m.senderAddress).toBe('0xab00000000000000000000000000000000001234');
    expect(m.senderInstitutionCode).toBeNull();
    expect(m.senderAccountNumber).toBeNull();
  });

  it('leaves currency, asset and amount alone apart from trimming', () => {
    // The adaptor spec section 3 is explicit, and decisions.md §3 says there is no format
    // check on currency. 'usdt_erc20' is a different asset string from 'USDT_ERC20' as far as
    // this system is concerned, and inventing a casing rule would book against the wrong one.
    const m = converted({
      ...crypto,
      currency: '  usdt_erc20  ',
      amount: '1000.000000000000000001',
    });
    expect(m.currency).toBe('usdt_erc20');
    expect(m.amount).toBe('1000.000000000000000001');
  });

  it('trims the transaction ID, which the column requires', () => {
    // `ck_txn_provider_txn_id` is '^\\S(.*\\S)?$': no leading or trailing whitespace. A pasted
    // ID often carries a trailing newline, and refusing it would be unhelpful when trimming is
    // unambiguous.
    expect(converted({ ...fiat, transactionId: '  TX-100\n' }).providerTxnId).toBe('TX-100');
  });

  it('keeps a fee of zero, which is different from no fee at all', () => {
    // `fee_amount >= 0` allows zero. "The provider charged nothing" and "the provider did not
    // report a fee" are different facts, and collapsing them loses one.
    expect(converted({ ...fiat, feeAmount: '0' }).feeAmount).toBe('0');
    expect(converted({ ...fiat, feeAmount: null }).feeAmount).toBeNull();
    expect(converted(fiat).feeAmount).toBeNull();
  });

  it('carries the note, which belongs on the status history and not on the deposit', () => {
    // `stp.deposit_transaction` has no note column; `stp.status_history.note` does.
    expect(converted({ ...fiat, note: 'phoned in by the client' }).note).toBe(
      'phoned in by the client',
    );
  });

  it('turns an empty optional into null rather than an empty string', () => {
    // '' in a text column means "the operator entered nothing", which is what null means.
    const m = converted({ ...fiat, reference: '  ', senderAccountName: '', receivingAccount: '' });
    expect(m.reference).toBeNull();
    expect(m.senderAccountName).toBeNull();
    expect(m.receivingAccount).toBeNull();
  });

  it('says what is wrong with an amount, not just that something is', () => {
    // The first version of this check reported an amount of '0' as "must be a decimal string
    // above zero, got string", which names the type when the type was never the problem.
    const zero = adaptor.convert({ ...fiat, amount: '0' }, RECEIVED);
    expect(zero.outcome).toBe('PARSE_FAILED');
    if (zero.outcome === 'PARSE_FAILED') {
      expect(zero.errorMessage).toContain('"0"');
      expect(zero.errorMessage).not.toMatch(/got string/);
    }

    const wrongType = adaptor.convert({ ...fiat, amount: 250.5 }, RECEIVED);
    if (wrongType.outcome === 'PARSE_FAILED') {
      expect(wrongType.errorMessage).toMatch(/decimal string, got number/);
    }
  });

  describe('refuses what the database would refuse, as PARSE_FAILED', () => {
    const cases: readonly { readonly why: string; readonly payload: unknown }[] = [
      { why: 'no rail', payload: { ...fiat, rail: undefined } },
      { why: 'unknown rail', payload: { ...fiat, rail: 'SWIFT' } },
      { why: 'no transaction id', payload: { ...fiat, transactionId: '   ' } },
      { why: 'no amount', payload: { ...fiat, amount: undefined } },
      { why: 'amount of zero', payload: { ...fiat, amount: '0' } },
      { why: 'negative amount', payload: { ...fiat, amount: '-5' } },
      { why: 'amount in scientific notation', payload: { ...fiat, amount: '2.5e2' } },
      { why: 'amount as a number, not a string', payload: { ...fiat, amount: 250.5 } },
      { why: 'no currency', payload: { ...fiat, currency: '  ' } },
      { why: 'no occurrence time', payload: { ...fiat, occurredAt: undefined } },
      { why: 'unparseable occurrence time', payload: { ...fiat, occurredAt: 'last tuesday' } },
      { why: 'negative fee', payload: { ...fiat, feeAmount: '-1' } },
      { why: 'fee in scientific notation', payload: { ...fiat, feeAmount: '1e2' } },
      // ck_txn_crypto: a crypto deposit needs both.
      { why: 'crypto with no network', payload: { ...crypto, network: undefined } },
      { why: 'crypto with no transaction hash', payload: { ...crypto, txHash: undefined } },
      // ck_txn_rail_fields: a fiat deposit cannot carry a receiving address, and the reverse.
      { why: 'fiat with a receiving address', payload: { ...fiat, receivingAddress: '0xabc' } },
      { why: 'crypto with a receiving account', payload: { ...crypto, receivingAccount: 'ACC-1' } },
      // ck_txn_fiat_fields: only a fiat deposit may carry sender account fields.
      {
        why: 'crypto with an institution code',
        payload: { ...crypto, senderInstitutionCode: '062000' },
      },
      {
        why: 'crypto with an account number',
        payload: { ...crypto, senderAccountNumber: '10482231' },
      },
      // An institution without an account number, or the reverse, identifies no account.
      {
        why: 'an institution code with no account number',
        payload: { ...fiat, senderAccountNumber: undefined },
      },
      {
        why: 'an account number with no institution code',
        payload: { ...fiat, senderInstitutionCode: undefined },
      },
      // A number has lost its leading zeros, and would otherwise read as "not given".
      {
        why: 'an institution code sent as a number',
        payload: { ...fiat, senderInstitutionCode: 62000 },
      },
    ];

    it.each(cases)('$why', ({ payload }) => {
      const result = adaptor.convert(payload, RECEIVED);
      expect(result.outcome).toBe('PARSE_FAILED');
      if (result.outcome === 'PARSE_FAILED') {
        expect(result.errorMessage).not.toBe('');
      }
    });
  });

  describe('the arrival time', () => {
    // The entry was received at 2026-10-08T00:00:00Z (RECEIVED).

    it('refuses an arrival later than the entry was received', () => {
      // A deposit cannot have arrived after we heard about it. The usual cause is a mistyped
      // year, and nothing downstream would catch it.
      const result = adaptor.convert({ ...fiat, occurredAt: '2026-10-09T00:00:00.000Z' }, RECEIVED);
      expect(result.outcome).toBe('PARSE_FAILED');
      if (result.outcome === 'PARSE_FAILED') expect(result.errorMessage).toMatch(/occurredAt/);
    });

    it('allows up to five minutes ahead, for a clock that disagrees with ours', () => {
      const m = converted({ ...fiat, occurredAt: '2026-10-08T00:04:59.000Z' });
      expect(m.occurredAt).toEqual(new Date('2026-10-08T00:04:59.000Z'));
    });

    it('refuses anything further ahead than that', () => {
      const result = adaptor.convert({ ...fiat, occurredAt: '2026-10-08T00:05:01.000Z' }, RECEIVED);
      expect(result.outcome).toBe('PARSE_FAILED');
    });
  });

  it('allows a fiat entry with no sender account details at all', () => {
    // The deposit is kept and goes to Waiting Confirm with no customer matched, which is what
    // the adaptor spec says to do. Refusing it here would lose a real deposit.
    const m = converted({
      ...fiat,
      senderAccountName: undefined,
      senderInstitutionCode: undefined,
      senderAccountNumber: undefined,
    });
    expect(m.senderInstitutionCode).toBeNull();
    expect(m.senderAccountNumber).toBeNull();
  });

  it('allows a crypto entry with no sender address', () => {
    // decisions.md §3 and the adaptor spec section 3: stored, then Waiting Confirm with
    // NO_CUSTOMER_MATCH.
    expect(converted({ ...crypto, senderAddress: undefined }).senderAddress).toBeNull();
  });

  it('never returns IGNORED', () => {
    // IGNORED exists for a channel that pushes several statuses for one transfer. An operator
    // only ever enters a completed deposit, so there is no such state here. If this ever
    // changes, the console needs to say what happened to the entry.
    for (const payload of [fiat, crypto, {}, null, { rail: 'FIAT' }]) {
      expect(adaptor.convert(payload, RECEIVED).outcome).not.toBe('IGNORED');
    }
  });

  it('never throws, whatever arrives', () => {
    // A throw would reach the operator as 500 instead of a message they can act on, and for a
    // webhook adaptor it would lose the message. Returning PARSE_FAILED keeps the record.
    for (const payload of [
      null,
      undefined,
      '',
      0,
      [],
      'a string',
      { rail: { nested: true } },
      { ...fiat, senderInstitutionCode: { nested: true } },
      { ...fiat, senderAccountNumber: 10482231 },
      Object.create(null),
    ]) {
      expect(() => adaptor.convert(payload, RECEIVED)).not.toThrow();
      expect(adaptor.convert(payload, RECEIVED).outcome).toBe('PARSE_FAILED');
    }
  });

  it('does not let a payload key overwrite the fields the adaptor decides', () => {
    // A console bug, or a crafted request, must not be able to set providerStatus or the
    // adaptor version: those say how the row was produced.
    const m = converted({ ...fiat, providerStatus: 'PENDING', adaptorVersion: 'forged-9' });
    expect(m.providerStatus).toBe('COMPLETED');
  });
});
