/**
 * The customer-matching decision, as a pure function.
 *
 * Separated from the database work so the four outcomes can be tested without a transaction,
 * a whitelist or a deposit. The matching RULE is one line of `decisions.md` — the same account,
 * whitelist only — and everything interesting is in what to do with the rows that rule returns.
 */

/** One active whitelist entry that is the deposit's sender account. */
export interface MatchCandidate {
  readonly entryId: string;
  readonly customerId: string;
  /**
   * Whether the customer has its RooRooEx account (provider, customer organisation, legal
   * entity). Needed to credit anyone: a customer without one cannot be matched.
   */
  readonly hasLedger: boolean;
  readonly customerStatus: string;
  /** The entry's asset is the deposit's. Only breaks a tie between one customer's entries. */
  readonly sameCurrency?: boolean;
}

/** `stp.dict_customer_match_result`. */
export type MatchResult = 'MATCHED' | 'NO_MATCH' | 'MULTIPLE_CUSTOMERS' | 'CUSTOMER_SUSPENDED';

export type MatchDecision =
  | {
      readonly result: 'MATCHED';
      readonly customerId: string;
      readonly entryId: string;
      readonly candidates: readonly MatchCandidate[];
      readonly note?: string;
    }
  | {
      readonly result: Exclude<MatchResult, 'MATCHED'>;
      readonly candidates: readonly MatchCandidate[];
      readonly note?: string;
    };

/**
 * Decides which customer a deposit belongs to, given every active whitelist entry that is its
 * sender account.
 *
 * The order of the checks is the order of the questions: can this be decided at all, is the
 * customer in a state that may be credited, and only then is it a match.
 */
export function decideMatch(candidates: readonly MatchCandidate[]): MatchDecision {
  if (candidates.length === 0) {
    return { result: 'NO_MATCH', candidates: [] };
  }

  const customers = new Set(candidates.map((c) => c.customerId));
  if (customers.size > 1) {
    /**
     * Two customers share this sender account. That is allowed, knowingly (the operator who added
     * the second one confirmed it and gave a reason), but it means the account alone cannot say
     * whose money this is, and crediting either would be a guess. A person chooses.
     *
     * Checked before the customer's status, because which customer this is cannot be decided
     * at all, which makes the state of any one of them not yet the question.
     */
    return {
      result: 'MULTIPLE_CUSTOMERS',
      candidates,
      note: `${customers.size} customers matched: ${[...customers].sort().join(', ')}`,
    };
  }

  // One customer. Every candidate is theirs, so the first will do for their details.
  const [first] = candidates;
  if (!first) return { result: 'NO_MATCH', candidates: [] };

  if (first.customerStatus !== 'ACTIVE') {
    // SUSPENDED or CLOSED. `stp.dict_wc_reason.CUSTOMER_SUSPENDED` covers both: neither may be
    // credited, and both need the same decision from an operator.
    return {
      result: 'CUSTOMER_SUSPENDED',
      candidates,
      note: `customer ${first.customerId} is ${first.customerStatus}`,
    };
  }

  if (!first.hasLedger) {
    /**
     * A customer with no RooRooEx account has nowhere for the money to go, so this is not a
     * match however well the account details agree — and reporting it as CUSTOMER_SUSPENDED puts
     * it in front of an operator, which is where it belongs.
     */
    return {
      result: 'CUSTOMER_SUSPENDED',
      candidates,
      note: `customer ${first.customerId} has no RooRooEx account (provider, organisation, legal entity)`,
    };
  }

  /**
   * One active customer. The chosen entry is the one with the lowest id.
   *
   * With one sender account per deposit there is at most one entry, so this is a tie-break that
   * never has anything to break. It stays because the choice must be the same on every run
   * if that ever changes: `stp.customer_match_attempt` is append-only, and a re-run that picked
   * a different entry would leave two MATCHED attempts naming different entries for one
   * deposit, while `stp.check_txn_customer_copy` requires the deposit's `whitelist_entry_id` to
   * agree with the latest one.
   *
   * Sorted on a copy: the caller's array is theirs.
   */
  const chosen =
    [...candidates].sort(
      (a, b) =>
        Number(b.sameCurrency ?? false) - Number(a.sameCurrency ?? false) ||
        (a.entryId < b.entryId ? -1 : 1),
    )[0] ?? first;

  return {
    result: 'MATCHED',
    customerId: chosen.customerId,
    entryId: chosen.entryId,
    candidates,
  };
}

/**
 * The Waiting Confirm reason a failed match becomes.
 *
 * The two dictionaries do not use the same spelling: `stp.dict_customer_match_result` has
 * `NO_MATCH` while `stp.dict_wc_reason` has `NO_CUSTOMER_MATCH`. Both are foreign keys, so the
 * mapping is not cosmetic — using one where the other belongs is a constraint violation.
 */
export const WC_REASON_FOR: Readonly<
  Record<
    Exclude<MatchResult, 'MATCHED'>,
    'NO_CUSTOMER_MATCH' | 'MULTIPLE_CUSTOMERS' | 'CUSTOMER_SUSPENDED'
  >
> = {
  NO_MATCH: 'NO_CUSTOMER_MATCH',
  MULTIPLE_CUSTOMERS: 'MULTIPLE_CUSTOMERS',
  CUSTOMER_SUSPENDED: 'CUSTOMER_SUSPENDED',
};
