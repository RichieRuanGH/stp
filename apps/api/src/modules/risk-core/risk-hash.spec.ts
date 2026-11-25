import {
  completionHash,
  instructionHash,
  type CompletionFacts,
  type ReviewInstruction,
} from './risk-hash';

const base: ReviewInstruction = {
  direction: 'CREDIT',
  subjectType: 'DEPOSIT',
  subjectId: '0192f3a0-0000-7000-8000-000000000001',
  externalTransactionId: 'EXT-1',
  currency: 'USD',
  amount: '250.5',
  customerId: '0192f3a0-0000-7000-8000-000000000002',
  ledgerProvider: 'PROV',
  ledgerCptyOrg: 'ORG',
  ledgerCptyAccount: 'ACC',
};

describe('instructionHash', () => {
  it('is a lower-case sha-256 hex digest', () => {
    expect(instructionHash(base)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('hashes 1.30 and 1.3 equally, and padded Postgres output the same as the plain value', () => {
    expect(instructionHash({ ...base, amount: '1.30' })).toBe(
      instructionHash({ ...base, amount: '1.3' }),
    );
    expect(instructionHash({ ...base, amount: '250.500000000000000000' })).toBe(
      instructionHash(base),
    );
    expect(instructionHash({ ...base, amount: '10.000' })).toBe(
      instructionHash({ ...base, amount: '10' }),
    );
  });

  it('changes with the amount, the currency, the customer, the ledger and the external id', () => {
    const h = instructionHash(base);
    const changed: Partial<ReviewInstruction>[] = [
      { amount: '250.6' },
      { currency: 'AUD' },
      { customerId: '0192f3a0-0000-7000-8000-000000000003' },
      { ledgerProvider: 'OTHER' },
      { ledgerCptyOrg: 'OTHER' },
      { ledgerCptyAccount: 'OTHER' },
      { externalTransactionId: 'EXT-2' },
      { direction: 'DEBIT' },
    ];
    for (const c of changed) expect(instructionHash({ ...base, ...c })).not.toBe(h);
  });

  it('ignores key order and fields that are not on the list', () => {
    const shuffled = Object.fromEntries(
      Object.entries(base).reverse(),
    ) as unknown as ReviewInstruction;
    const withExtra = { ...base, note: 'x', occurredAt: 'now' } as unknown as ReviewInstruction;
    expect(instructionHash(shuffled)).toBe(instructionHash(base));
    expect(instructionHash(withExtra)).toBe(instructionHash(base));
  });
});

describe('completionHash', () => {
  const report: CompletionFacts = {
    direction: 'CREDIT',
    subjectType: 'DEPOSIT',
    subjectId: '0192f3a0-0000-7000-8000-000000000001',
    requestNo: 'REQ-1',
    externalTransactionId: 'EXT-1',
    rooRooTransactionId: 'ROO-9',
    currency: 'USD',
    amount: '250.5',
    ledgerProvider: 'PROV',
    ledgerCptyOrg: 'ORG',
    ledgerCptyAccount: 'ACC',
  };

  it('is a sha-256 hex digest that does not care how the amount is spelled', () => {
    expect(completionHash(report)).toMatch(/^[0-9a-f]{64}$/);
    expect(completionHash({ ...report, amount: '250.500000000000000000' })).toBe(
      completionHash(report),
    );
  });

  it('changes with the RooRooEx id, and a missing id is its own value', () => {
    expect(completionHash({ ...report, rooRooTransactionId: 'ROO-10' })).not.toBe(
      completionHash(report),
    );
    const none = completionHash({ ...report, rooRooTransactionId: null });
    expect(none).not.toBe(completionHash(report));
    expect(none).not.toBe(completionHash({ ...report, rooRooTransactionId: '' }));
  });

  it('changes with the request number and the instruction fields, and is not the instruction hash', () => {
    const h = completionHash(report);
    expect(completionHash({ ...report, requestNo: 'REQ-2' })).not.toBe(h);
    expect(completionHash({ ...report, currency: 'AUD' })).not.toBe(h);
    expect(completionHash({ ...report, ledgerCptyAccount: 'OTHER' })).not.toBe(h);
    expect(h).not.toBe(instructionHash({ ...base, amount: '250.5' }));
  });
});
