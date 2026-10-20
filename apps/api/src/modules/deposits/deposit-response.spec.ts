import {
  formatAmount,
  senderDisplay,
  toDepositResponse,
  type DepositRow,
} from './deposit-response';

const row: DepositRow = {
  txn_id: '0199a0b0-0000-7000-8000-000000000001',
  provider_txn_id: 'BCB-2026-100481',
  received_at: new Date('2026-10-08T01:00:00.000Z'),
  occurred_at: new Date('2026-10-08T00:30:00.000Z'),
  channel_code: 'MANUAL',
  rail: 'FIAT',
  currency: 'AUD',
  amount: '48250.000000000000000000',
  fee_amount: null,
  sender_account_name: 'Harbour Lane Capital',
  sender_address: null,
  reference: 'INV-4471',
  network: null,
  customer_name: 'Harbour Lane Capital',
  customer_id: '0199a0b0-0000-7000-8000-0000000000c1',
  status: 'PROCESSING',
  wc_reason: null,
  tx_hash: null,
  entered_by_name: null,
  entry_note: null,
  rooroo_transaction_id: null,
};

describe('what a deposit says about how it was entered', () => {
  it('shows the end of the transaction hash, never all of it', () => {
    // On a public chain the full hash leads straight to the sender's address, which this
    // response deliberately shows only the end of.
    const r = toDepositResponse({ ...row, rail: 'CRYPTO', tx_hash: '0x5f2a9b1c0de4c09b' });
    expect(r.txHashDisplay).toBe('****c09b');
  });

  it('has no hash to show for a fiat deposit', () => {
    expect(toDepositResponse(row).txHashDisplay).toBeNull();
  });

  it('names who entered a manual deposit, and carries the note they left', () => {
    const r = toDepositResponse({
      ...row,
      entered_by_name: 'Lena (dev operator)',
      entry_note: 'From the CBA statement of 8 Oct',
      rooroo_transaction_id: null,
    });
    expect(r.enteredBy).toBe('Lena (dev operator)');
    expect(r.note).toBe('From the CBA statement of 8 Oct');
  });
});

describe('formatAmount', () => {
  it('drops the trailing zeros numeric(38,18) returns', () => {
    // What the column actually gives back, and what a real-data check showed on screen.
    expect(formatAmount('48250.000000000000000000')).toBe('48250.00');
    expect(formatAmount('1250.750000000000000000')).toBe('1250.75');
  });

  it('keeps every digit that is not a trailing zero', () => {
    // Trimming is not rounding. A crypto amount with real precision must survive intact.
    expect(formatAmount('0.000000000000000001')).toBe('0.000000000000000001');
    expect(formatAmount('1000.123456789012345678')).toBe('1000.123456789012345678');
    expect(formatAmount('25000.000000000000000100')).toBe('25000.0000000000000001');
  });

  it('keeps two decimal places at minimum', () => {
    // '48250.' or '48250' read wrong for money.
    expect(formatAmount('48250.000000000000000000')).toBe('48250.00');
    expect(formatAmount('7')).toBe('7.00');
    expect(formatAmount('7.100000000000000000')).toBe('7.10');
  });

  it('never loses a digit from a value too large for a JavaScript number', () => {
    // 20 integer digits. Anything that went through Number() would come back wrong here.
    expect(formatAmount('99999999999999999999.990000000000000000')).toBe('99999999999999999999.99');
  });
});

describe('senderDisplay', () => {
  it('shows the account name when the channel sent one', () => {
    expect(senderDisplay(row)).toBe('Harbour Lane Capital');
  });

  it('masks an address down to its last four characters', () => {
    // Enough to recognise, not enough to reuse (guide section 11).
    expect(
      senderDisplay({
        ...row,
        sender_account_name: null,
        sender_address: '0xab5801a7d398351b8be11c439e05c5b3259aec9b',
      }),
    ).toBe('****ec9b');
  });

  it('shows a dash rather than an empty cell when there is nothing', () => {
    expect(senderDisplay({ ...row, sender_account_name: '  ', sender_address: null })).toBe('—');
  });
});

describe('toDepositResponse', () => {
  it('sends the operator-facing transaction number, not only the internal id', () => {
    // The console's "Transaction no" column was rendering the UUID. The operator typed
    // BCB-2026-100481 and has to see it to know which deposit this is.
    const response = toDepositResponse(row);
    expect(response.providerTxnId).toBe('BCB-2026-100481');
    expect(response.txnId).toBe('0199a0b0-0000-7000-8000-000000000001');
  });

  it('reports the age in whole minutes, never negative', () => {
    expect(toDepositResponse(row, new Date('2026-10-08T01:45:30.000Z')).ageMinutes).toBe(45);
    // A clock skew between the database and this process must not show "-3 min".
    expect(toDepositResponse(row, new Date('2026-10-08T00:59:00.000Z')).ageMinutes).toBe(0);
  });

  it('keeps the amount a string the whole way', () => {
    expect(typeof toDepositResponse(row).grossAmount).toBe('string');
    expect(toDepositResponse({ ...row, fee_amount: '12.500000000000000000' }).fee).toBe('12.50');
    expect(toDepositResponse(row).fee).toBeNull();
  });
});
