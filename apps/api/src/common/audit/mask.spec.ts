import { mask } from './mask';

/**
 * The guide, section 11: "Mask account numbers and addresses (last 4 characters)", and
 * section 10 repeats it for logs. `before_data` and `after_data` on an audit event hold whole
 * rows, so an unmasked write would put every whitelisted account number into a table that
 * operators with `AUDIT_VIEW` can read and that is designed to be exported.
 */
describe('mask', () => {
  it('keeps the last four characters of an account number, and hides the rest', () => {
    expect(mask({ account_number: '10482231' })).toEqual({ account_number: '****2231' });
  });

  it('masks every account field a fiat format can carry', () => {
    expect(
      mask({
        bsb: '062000',
        sort_code: '601613',
        routing_number: '021000021',
        iban: 'GB29NWBK60161331926819',
        bic: 'NWBKGB2L',
        account_number: '31926819',
      }),
    ).toEqual({
      bsb: '****2000',
      sort_code: '****1613',
      routing_number: '****0021',
      iban: '****6819',
      bic: '****GB2L',
      account_number: '****6819',
    });
  });

  it('masks crypto addresses, tags and transaction hashes', () => {
    expect(
      mask({
        sender_address: '0xab00000000000000000000000000000000001234',
        receiving_address: '0xcd00000000000000000000000000000000005678',
        address: 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb',
        memo_tag: '99887766',
        tx_hash: '0xdeadbeefcafe',
        network: 'ETHEREUM',
      }),
    ).toEqual({
      sender_address: '****1234',
      receiving_address: '****5678',
      address: '****uWwb',
      memo_tag: '****7766',
      tx_hash: '****cafe',
      // Not sensitive, and needed to read the record at all.
      network: 'ETHEREUM',
    });
  });

  it('leaves the fields an operator needs in order to read the record', () => {
    const row = {
      txn_id: '0199a0b0-0000-7000-8000-000000000001',
      provider_txn_id: 'TX-100',
      currency: 'AUD',
      amount: '12400.00',
      status: 'NEW',
      occurred_at: '2026-10-07T01:02:03.000Z',
      sender_account_name: 'Harbour Lane Capital',
    };
    expect(mask(row)).toEqual(row);
  });

  it('hides a secret completely, not just its first characters', () => {
    // Last four characters of a password or token are still four characters of it, and a
    // token's tail is enough to recognise it in a log.
    expect(mask({ password: 'correct-horse', token: 'abc.def.ghi', secret: 'x' })).toEqual({
      password: '****',
      token: '****',
      secret: '****',
    });
  });

  it('reaches into nested objects, which is where account fields actually live', () => {
    // stp.deposit_transaction.sender_account_fields is jsonb shaped like this.
    expect(
      mask({
        rail: 'FIAT',
        sender_account_fields: { AU_BSB: { bsb: '062000', account_number: '10482231' } },
      }),
    ).toEqual({
      rail: 'FIAT',
      sender_account_fields: { AU_BSB: { bsb: '****2000', account_number: '****2231' } },
    });
  });

  it('reaches into arrays', () => {
    expect(
      mask({ keys: [{ account_number: '11112222' }, { account_number: '33334444' }] }),
    ).toEqual({ keys: [{ account_number: '****2222' }, { account_number: '****4444' }] });
  });

  it('masks a short value entirely rather than revealing all of it', () => {
    // '12' masked as '****12' would be the whole value plus decoration.
    expect(mask({ account_number: '12' })).toEqual({ account_number: '****' });
    expect(mask({ account_number: '1234' })).toEqual({ account_number: '****' });
    expect(mask({ account_number: '12345' })).toEqual({ account_number: '****2345' });
  });

  it('hides a raw payload wholesale, because its shape is the provider’s, not ours', () => {
    // raw.raw_message.payload_text is whatever the channel sent. Its field names are not
    // known in advance, so no key list can find the account number inside it.
    expect(mask({ payload_text: '{"beneficiary":{"acct":"10482231"}}' })).toEqual({
      payload_text: '****',
    });
  });

  it('is case-insensitive about key names, since channels choose their own spelling', () => {
    expect(mask({ AccountNumber: '10482231', IBAN: 'GB29NWBK60161331926819' })).toEqual({
      AccountNumber: '****2231',
      IBAN: '****6819',
    });
  });

  it('passes through null and non-string values at a sensitive key without crashing', () => {
    expect(mask({ account_number: null, memo_tag: 7, address: true })).toEqual({
      account_number: null,
      memo_tag: '****',
      address: '****',
    });
  });

  it('returns null and primitives unchanged, so a caller need not check first', () => {
    expect(mask(null)).toBeNull();
    expect(mask(undefined)).toBeUndefined();
    expect(mask('plain')).toBe('plain');
    expect(mask(42)).toBe(42);
  });

  it('does not modify the row it was given', () => {
    // The same object is often returned to the caller after being audited.
    const row = { account_number: '10482231' };
    mask(row);
    expect(row.account_number).toBe('10482231');
  });
});
