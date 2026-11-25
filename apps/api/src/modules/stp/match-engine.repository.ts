import { sql } from 'kysely';
import type { Queryable, Tx } from '../../common/db/db';
import { SYSTEM_USER_ID } from '../../common/db/db';
import type { MatchCandidate, MatchDecision } from './decide-match';

/** A deposit this run is responsible for, and whether it was already claimed by a dead run. */
export interface ClaimedDeposit {
  readonly txnId: string;
  /** NEW on a first claim, PROCESSING when an abandoned lease was taken over. */
  readonly previousStatus: 'NEW' | 'PROCESSING';
}

/**
 * Takes up to `batchSize` deposits that need matching, locking them for this transaction.
 *
 * `FOR UPDATE SKIP LOCKED`, and it is worth being precise about what each half does, because
 * the obvious reading is wrong.
 *
 * What makes two overlapping runs disjoint is the `status` predicate, not the lock mode: after
 * acquiring a lock PostgreSQL re-evaluates the WHERE clause, and by then the first run has
 * committed the rows as PROCESSING with a fresh lease, so they no longer qualify. Plain
 * `FOR UPDATE` would give the same disjoint result — a measured fact, not a guess: removing
 * SKIP LOCKED leaves the concurrency test passing.
 *
 * What SKIP LOCKED adds is that the second run does not WAIT. Without it, an overlapping run
 * blocks until the first commits and then finds nothing to do, so the cron run and an
 * admin-triggered run serialise behind each other instead of the second returning immediately.
 *
 * Two kinds of row qualify:
 *   - NEW: never matched.
 *   - PROCESSING with a lease older than `leaseMinutes`: a previous run claimed it and never
 *     came back. Only while no credit has been attempted (`retry_count = 0`): once crediting
 *     has started, a stale lease means a credit may be in doubt, and `CreditingService` owns
 *     it — re-matching it here would keep renewing the lease and hide it from that check. `ix_txn_stale_claim` indexes exactly this predicate, which is how the schema
 *     says this recovery is intended. Without it, a run that dies mid-batch strands its
 *     deposits in PROCESSING forever, with no error anywhere.
 *
 * Oldest first (`ix_txn_status_created`): a deposit should not wait longer because later ones
 * arrived.
 */
export async function claimDeposits(
  tx: Tx,
  opts: { batchSize: number; leaseMinutes: number; onlyTxnId?: string | undefined },
): Promise<readonly ClaimedDeposit[]> {
  // Optionally just one deposit: a manual entry is processed the moment it is saved.
  const only = opts.onlyTxnId ? sql`and txn_id = ${opts.onlyTxnId}` : sql``;
  const { rows } = await sql<{ txn_id: string; status: 'NEW' | 'PROCESSING' }>`
    select txn_id, status
    from stp.deposit_transaction
    where (status = 'NEW'
       or (status = 'PROCESSING'
           and retry_count = 0
           and claimed_at < now() - make_interval(mins => ${opts.leaseMinutes})
           -- A deposit waiting on, or decided by, the risk review is not a dead run's leftover: re-matching
           -- it would open a fresh review and quietly undo a rejection.
           and not exists (
             select 1 from risk.risk_review r
             where r.deposit_txn_id = txn_id and r.status <> 'SUPERSEDED')))
       ${only}
    order by created_at
    limit ${opts.batchSize}
    for update skip locked
  `.execute(tx);

  return rows.map((r) => ({ txnId: r.txn_id, previousStatus: r.status }));
}

/**
 * Refreshes the lease on a deposit this run took over from a dead one.
 *
 * Not a status transition — the status is already PROCESSING — so it writes no
 * `stp.status_history` row. A history row saying PROCESSING → PROCESSING would be noise in the
 * one place an operator reads to understand what happened to a deposit. The takeover is
 * counted in the run summary instead, which is where "a previous run died" belongs.
 */
export async function renewClaim(tx: Tx, txnId: string): Promise<void> {
  await tx
    .updateTable('stp.deposit_transaction')
    .set({ claimed_at: new Date() })
    .where('txn_id', '=', txnId)
    .where('status', '=', 'PROCESSING')
    .execute();
}

/**
 * The active whitelist entry that is this deposit's sender account.
 *
 * This is the whole matching rule, from decisions.md: the same account, whitelist only. A fiat
 * deposit matches on institution code + account number, a crypto deposit on network + address +
 * tag (an absent tag equal to an absent tag). No currency comparison, no fuzzy matching, and the
 * reference is never matched. The customer is joined in because the decision needs their status
 * and their RooRoo user id.
 *
 * Plain equality on columns, because both sides were normalised by the same database functions
 * as they were stored (`customer.whitelist_normalise`, `stp.deposit_normalise_sender`). A deposit
 * with no sender details has NULL columns, which equal nothing, so it matches nobody and goes to
 * Waiting Confirm.
 *
 * Several rows are normal: one customer has an entry per asset for the same account, and two
 * customers may share an account (with a confirmed reason). `decideMatch` decides: several
 * customers is Waiting Confirm, several entries of one customer picks the one in the deposit's
 * own asset.
 */
export async function findMatchCandidates(
  q: Queryable,
  txnId: string,
): Promise<readonly MatchCandidate[]> {
  const { rows } = await sql<{
    entry_id: string;
    customer_id: string;
    customer_status: string;
    has_ledger: boolean;
    same_currency: boolean;
  }>`
    select e.entry_id, e.customer_id, c.status as customer_status,
           (c.ledger_provider is not null) as has_ledger,
           (upper(e.currency) = upper(d.currency)) as same_currency
    from stp.deposit_transaction d
    join customer.whitelist_entry e
      on e.status = 'ACTIVE'
     and (
          (d.rail = 'FIAT'
           and e.entry_type = 'FIAT_ACCOUNT'
           and e.institution_code = d.sender_institution_code
           and e.account_number = d.sender_account_number)
       or (d.rail = 'CRYPTO'
           and e.entry_type = 'CRYPTO_ADDRESS'
           and e.network = d.network
           and e.address = d.sender_address
           and coalesce(e.memo_tag, '') = coalesce(d.memo_tag, ''))
     )
    join customer.customer c on c.customer_id = e.customer_id
    where d.txn_id = ${txnId}
    order by e.entry_id
  `.execute(q);

  return rows.map((r) => ({
    entryId: r.entry_id,
    customerId: r.customer_id,
    hasLedger: r.has_ledger,
    customerStatus: r.customer_status,
    sameCurrency: r.same_currency,
  }));
}

/**
 * Records the attempt and everything it considered, and returns the attempt id.
 *
 * decisions.md: "Matching process data goes in separate (append-only) tables, never as updates
 * that overwrite the original transaction row's evidence." Both tables refuse UPDATE and
 * DELETE, so this is a log in the strict sense.
 *
 * The candidates are the evidence. When the match is refused because the customer is suspended,
 * the candidate is the only record of WHICH entry and customer were found: the attempt itself
 * names no customer unless the result is MATCHED.
 */
export async function recordAttempt(
  tx: Tx,
  txnId: string,
  decision: MatchDecision,
  /**
   * The person who chose the customer, when it was a choice and not a rule's answer. Recorded as
   * a MANUAL attempt in their name (`ck_attempt_manual`), never as the SYSTEM's. Only a MATCHED
   * result can be manual.
   */
  manualBy?: string,
): Promise<string> {
  const matched = decision.result === 'MATCHED' ? decision : null;

  const attempt = await tx
    .insertInto('stp.customer_match_attempt')
    .values({
      txn_id: txnId,
      result: decision.result,
      method: manualBy ? 'MANUAL' : 'AUTO',
      /**
       * `ck_attempt_auto`: an AUTO attempt is the SYSTEM user's work and carries no approval
       * fields. Automatic work must never be attributed to a person — the audit trail would
       * say an operator made a decision nobody made.
       */
      matched_by: manualBy ?? SYSTEM_USER_ID,
      // `ck_attempt_chosen`: these two are set exactly when the result is MATCHED.
      customer_id: matched?.customerId ?? null,
      whitelist_entry_id: matched?.entryId ?? null,
      note: decision.note ?? null,
    })
    .returning('attempt_id')
    .executeTakeFirstOrThrow();

  const attemptId = String(attempt.attempt_id);

  if (decision.candidates.length > 0) {
    await tx
      .insertInto('stp.customer_match_candidate')
      .values(
        decision.candidates.map((c) => ({
          attempt_id: attemptId,
          whitelist_entry_id: c.entryId,
          customer_id: c.customerId,
        })),
      )
      .execute();
  }

  return attemptId;
}

/**
 * Copies the matched customer onto the deposit, leaving it PROCESSING.
 *
 * The deposit's `customer_id` is a COPY, not the source of truth:
 * `stp.check_txn_customer_copy` is a deferred trigger that refuses the transaction unless these
 * three columns equal the deposit's latest MATCHED attempt. So the attempt is written first and
 * this follows, and neither can be written without the other.
 *
 * The status stays PROCESSING on purpose. DONE needs an agreeing RooRoo record
 * (`stp.check_done_has_match`), which crediting produces — the engine has no business
 * producing it.
 */
/**
 * Clears the customer a deposit was once matched to.
 *
 * Needed when a re-match no longer finds that customer. `stp.check_txn_customer_copy` refuses a
 * deposit whose `customer_id` is set unless its LATEST attempt is a MATCHED one naming the same
 * customer — so writing a NO_MATCH attempt while the old columns stay behind is refused at
 * COMMIT, with a deferred-constraint error inside an operator's click.
 *
 * Both columns go together because the constraint reads both: they are one fact about the
 * deposit, not two.
 */
export async function clearCustomerFromDeposit(tx: Tx, txnId: string): Promise<void> {
  await tx
    .updateTable('stp.deposit_transaction')
    .set({ customer_id: null, whitelist_entry_id: null })
    .where('txn_id', '=', txnId)
    .where('status', '=', 'PROCESSING')
    .execute();
}

export async function copyCustomerToDeposit(
  tx: Tx,
  txnId: string,
  matched: { customerId: string; entryId: string },
): Promise<void> {
  await tx
    .updateTable('stp.deposit_transaction')
    .set({
      customer_id: matched.customerId,
      whitelist_entry_id: matched.entryId,
    })
    .where('txn_id', '=', txnId)
    .where('status', '=', 'PROCESSING')
    .execute();
}
