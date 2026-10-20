import { describe, expect, it } from 'vitest';
import { AMOUNT_PATTERN, amountSchema, manualSchema } from './manual-schema';

const ok = (v: string) => amountSchema.safeParse(v).success;

describe('amount validation', () => {
  it('accepts ordinary amounts', () => {
    for (const v of ['0.01', '1', '1000', '48250.00', '1.25000000', '250000.00']) {
      expect(ok(v), `${v} should be accepted`).toBe(true);
    }
  });

  // numeric(38,18): the smallest representable unit must survive, unrounded.
  it('accepts the full 18 decimal places', () => {
    expect(ok('0.000000000000000001')).toBe(true);
    expect(ok('1.250000000000000000')).toBe(true);
  });

  it('rejects a 19th decimal place, which the column cannot hold', () => {
    expect(ok('0.0000000000000000001')).toBe(false);
  });

  it('rejects scientific notation, which would be read as a float', () => {
    for (const v of ['1e3', '1E3', '1.5e-10', '-1e3']) {
      expect(ok(v), `${v} should be rejected`).toBe(false);
    }
  });

  it('rejects a thousands separator rather than guessing what it means', () => {
    // "1,000" is 1000 in English and could be 1.000 elsewhere. Guessing is worse than asking.
    expect(ok('1,000.00')).toBe(false);
    expect(ok('1 000.00')).toBe(false);
  });

  it('rejects a leading plus or minus', () => {
    expect(ok('+1')).toBe(false);
    expect(ok('-1')).toBe(false);
    expect(ok('-0.5')).toBe(false);
  });

  it('rejects a bare or trailing decimal point', () => {
    expect(ok('.5')).toBe(false);
    expect(ok('1.')).toBe(false);
    expect(ok('.')).toBe(false);
  });

  it('rejects leading zeros, which read as a typo or a truncated paste', () => {
    expect(ok('0001.5')).toBe(false);
    expect(ok('00')).toBe(false);
  });

  it('rejects an amount of zero however it is written', () => {
    expect(ok('0')).toBe(false);
    expect(ok('0.0')).toBe(false);
    expect(ok('0.000000000000000000')).toBe(false);
  });

  it('rejects full-width digits, which look right and are not', () => {
    expect(ok('１０００')).toBe(false);
  });

  it('bounds the integer part at 20 digits', () => {
    expect(ok('1'.repeat(20))).toBe(true);
    expect(ok('1'.repeat(21))).toBe(false);
  });

  it('rejects empty, whitespace and non-numeric text', () => {
    for (const v of ['', ' ', '\t', 'abc', 'NaN', 'Infinity']) {
      expect(ok(v), `${v} should be rejected`).toBe(false);
    }
  });

  it('exposes the pattern so the input can advertise it', () => {
    expect(AMOUNT_PATTERN.test('48250.00')).toBe(true);
    expect(AMOUNT_PATTERN.test('1e3')).toBe(false);
  });
});

describe('manual deposit schema', () => {
  /** The sender account is CHOSEN from the whitelist: the form holds only the entry's id. */
  const account = { whitelistEntryId: '0199a0b0-0000-7000-8000-00000000e001' };
  const base = {
    transactionId: 'OPS-2026-10-06-001',
    asset: 'AUD',
    grossAmount: '12400.00',
    fee: '',
    reference: '',
    receivingAccount: '',
    // When the money arrived, from the statement. `occurred_at` is NOT NULL.
    occurredAt: '2026-10-06T09:30',
    ...account,
  };
  const crypto = { ...base, txHash: 'a3f1c0de' };

  it('accepts a complete fiat entry with a chosen sender account', () => {
    expect(manualSchema('FIAT').safeParse(base).success).toBe(true);
  });

  it('requires the sender account to be chosen, on both kinds', () => {
    for (const [kind, values] of [
      ['FIAT', base],
      ['CRYPTO', crypto],
    ] as const) {
      const r = manualSchema(kind).safeParse({ ...values, whitelistEntryId: '' });
      expect(r.success, kind).toBe(false);
      if (!r.success) {
        expect(r.error.issues.some((i) => i.path.join('.') === 'whitelistEntryId')).toBe(true);
      }
    }
  });

  it('requires the transaction id, because it is the duplicate key', () => {
    expect(manualSchema('FIAT').safeParse({ ...base, transactionId: '   ' }).success).toBe(false);
  });

  it.each([
    ['letters, digits, underscore, dot and hyphen', 'RooRoo_STP_8F3A.1C-9D'],
    ['a plain number', '3545504999'],
  ])('accepts a transaction ID of %s', (_why, transactionId) => {
    expect(manualSchema('FIAT').safeParse({ ...base, transactionId }).success).toBe(true);
  });

  it.each([
    ['a space', 'has a space'],
    ['a slash', 'a/b'],
    ['non-ASCII letters', 'idé'],
    ['more than 64 characters', 'x'.repeat(65)],
  ])('refuses a transaction ID with %s, which RooRooEx cannot be given', (_why, transactionId) => {
    const r = manualSchema('FIAT').safeParse({ ...base, transactionId });
    expect(r.success).toBe(false);
    if (!r.success) {
      expect(r.error.issues.some((i) => i.path.join('.') === 'transactionId')).toBe(true);
    }
  });

  it('accepts any asset string, with no reference list', () => {
    for (const asset of ['AUD', 'USDT_TRX', 'wBTC', 'xyz-123', 'ETH']) {
      const r = manualSchema('FIAT').safeParse({ ...base, asset });
      expect(r.success, `${asset} should be accepted as-is`).toBe(true);
    }
  });

  it('trims the asset but does not change its case', () => {
    const r = manualSchema('FIAT').safeParse({ ...base, asset: '  usdt_trx  ' });
    expect(r.success).toBe(true);
    if (r.success) expect(r.data.asset).toBe('usdt_trx');
  });

  it('requires the transaction hash on a crypto entry', () => {
    // `ck_txn_crypto` and the adaptor both require it: the hash is the only way to look the
    // transfer up on chain. Without this field the API refused every crypto entry the form sent.
    const r = manualSchema('CRYPTO').safeParse({ ...crypto, txHash: '   ' });
    expect(r.success).toBe(false);
    if (!r.success) expect(r.error.issues.some((i) => i.path.join('.') === 'txHash')).toBe(true);
  });

  it('accepts a crypto entry with a chosen account and a hash, and asks for no network or address', () => {
    // The network, address and memo come from the chosen whitelist entry.
    expect(manualSchema('CRYPTO').safeParse(crypto).success).toBe(true);
  });

  it('bounds the note at the length the API accepts', () => {
    // Past 1000 characters the API answers 400 in Nest's own words; the form says it first.
    const entry = (note: string) => manualSchema('FIAT').safeParse({ ...base, note });
    expect(entry('x'.repeat(1000)).success).toBe(true);
    expect(entry('x'.repeat(1001)).success).toBe(false);
  });

  describe('when the deposit arrived', () => {
    /**
     * `occurred_at` is when the money moved, not when the form was filled in. Without this
     * field the only value available would be "now", which would record every manual entry as
     * having happened at the moment of typing — wrong, and nothing afterwards reveals it,
     * because the column is only ever read as the truth.
     */
    it('is required', () => {
      expect(manualSchema('FIAT').safeParse({ ...base, occurredAt: '' }).success).toBe(false);
    });

    it('refuses a time that has not happened yet', () => {
      // Catches the common typo of a year entered as next year.
      const nextYear = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString().slice(0, 16);
      expect(manualSchema('FIAT').safeParse({ ...base, occurredAt: nextYear }).success).toBe(false);
    });

    it('accepts a time in the past, however long ago', () => {
      // A statement reconciled weeks later is a normal reason to enter a deposit by hand.
      const r = manualSchema('FIAT').safeParse({ ...base, occurredAt: '2026-01-02T08:15' });
      expect(r.success).toBe(true);
    });

    it('tolerates a clock a few minutes ahead of the server', () => {
      const soon = new Date(Date.now() + 60_000).toISOString().slice(0, 16);
      expect(manualSchema('FIAT').safeParse({ ...base, occurredAt: soon }).success).toBe(true);
    });
  });

  it('accepts an empty fee and validates a present one as an amount', () => {
    expect(manualSchema('CRYPTO').safeParse({ ...crypto, fee: '' }).success).toBe(true);
    expect(manualSchema('CRYPTO').safeParse({ ...crypto, fee: '1e2' }).success).toBe(false);
  });
});
