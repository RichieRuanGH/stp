import { decideMatch, type MatchCandidate } from './decide-match';

const entry = (over: Partial<MatchCandidate> = {}): MatchCandidate => ({
  entryId: '0199a0b0-0000-7000-8000-00000000e001',
  customerId: '0199a0b0-0000-7000-8000-00000000c001',
  hasLedger: true,
  customerStatus: 'ACTIVE',
  ...over,
});

describe('decideMatch', () => {
  it('matches when one active customer owns the only entry found', () => {
    const e = entry();
    expect(decideMatch([e])).toEqual({
      result: 'MATCHED',
      customerId: e.customerId,
      entryId: e.entryId,
      candidates: [e],
    });
  });

  it('finds no customer when nothing matched', () => {
    // The deposit is kept and an operator resolves it. Adaptor spec: no sender account, or one
    // that is on no entry, both end here.
    expect(decideMatch([])).toEqual({ result: 'NO_MATCH', candidates: [] });
  });

  it('reports more than one customer when the keys span two of them', () => {
    /**
     * Not reachable from the database as it stands: one sender account, and one ACTIVE entry per
     * account (`ux_whitelist_fiat_active`), so two customers cannot be found. The function still
     * answers it, because crediting either would only be a guess — it is the defence, and this
     * is where it is pinned.
     */
    const a = entry({ customerId: 'cust-a', entryId: 'entry-a' });
    const b = entry({ customerId: 'cust-b', entryId: 'entry-b' });
    const decision = decideMatch([a, b]);
    expect(decision.result).toBe('MULTIPLE_CUSTOMERS');
    // Both are recorded, so the operator sees what the engine saw.
    expect(decision.candidates).toEqual([a, b]);
  });

  it('reports more than one customer even when one of them is suspended', () => {
    // Ambiguity comes first: which customer this is cannot be decided, so the state of either
    // one is not yet the question.
    const a = entry({ customerId: 'cust-a' });
    const b = entry({ customerId: 'cust-b', customerStatus: 'SUSPENDED' });
    expect(decideMatch([a, b]).result).toBe('MULTIPLE_CUSTOMERS');
  });

  it('reports a suspended customer rather than crediting them', () => {
    expect(decideMatch([entry({ customerStatus: 'SUSPENDED' })]).result).toBe('CUSTOMER_SUSPENDED');
  });

  it('reports a closed customer the same way, since neither may be credited', () => {
    // `customer.dict_customer_status`: ACTIVE, SUSPENDED, CLOSED. Only ACTIVE may be credited,
    // and the Waiting Confirm reason covers both of the others.
    expect(decideMatch([entry({ customerStatus: 'CLOSED' })]).result).toBe('CUSTOMER_SUSPENDED');
  });

  it('matches one customer found through several of their own entries', () => {
    // Not reachable today (one entry per account), but the answer must not depend on how many
    // entries of one customer are found: it is the same customer twice, not ambiguity.
    const first = entry({ entryId: 'entry-1' });
    const second = entry({ entryId: 'entry-2' });
    const decision = decideMatch([second, first]);
    expect(decision.result).toBe('MATCHED');
    if (decision.result !== 'MATCHED') return;
    /**
     * The chosen entry is the lowest entry id. There is no business reason to prefer either,
     * but the choice must be the same every time: `stp.customer_match_attempt` is append-only
     * and a re-run that picked the other entry would leave two MATCHED attempts naming
     * different entries for one deposit, and the deposit's own `whitelist_entry_id` must agree
     * with the latest of them (`stp.check_txn_customer_copy`).
     */
    expect(decision.entryId).toBe('entry-1');
    expect(decision.candidates).toHaveLength(2);
  });

  it('is decided by customer, not by how many entries were found', () => {
    const same = [entry({ entryId: 'e1' }), entry({ entryId: 'e2' }), entry({ entryId: 'e3' })];
    expect(decideMatch(same).result).toBe('MATCHED');
  });

  it('refuses to match a customer with no RooRooEx account', () => {
    /**
     * A customer without its provider, organisation and legal entity cannot be credited — there
     * is nowhere to credit to — so this is an operator's problem, not a match.
     */
    const decision = decideMatch([entry({ hasLedger: false })]);
    expect(decision.result).toBe('CUSTOMER_SUSPENDED');
    expect(decision.note).toMatch(/no RooRooEx account/i);
  });

  it('does not consider currency', () => {
    // decisions.md, open items: matching rules beyond the exact account (question skipped;
    // default = the same account, whitelist only). The account holds no currency, and the
    // whitelist entry's currency is not consulted — so an AUD account receiving USD matches.
    // Recorded here because it is a deliberate default and surprising if met by accident.
    expect(decideMatch([entry()]).result).toBe('MATCHED');
  });

  it('does not change the array it was given', () => {
    // The sort for determinism must not reorder the caller's rows.
    const rows = [entry({ entryId: 'Z' }), entry({ entryId: 'A' })];
    decideMatch(rows);
    expect(rows[0]?.entryId).toBe('Z');
  });
});
