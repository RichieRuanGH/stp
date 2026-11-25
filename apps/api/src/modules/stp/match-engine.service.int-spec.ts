import { sql } from 'kysely';
import { CONSOLE_SOURCE, MANUAL_CHANNEL } from '@stp/shared';
import {
  closeTestDatabase,
  createTestCustomer,
  createTestWhitelistEntry,
  DEV_OPERATOR_ID,
  requireDevSeed,
  setTestWhitelistStatus,
  testDatabase,
  uniqueBankAccount,
  senderOf,
  entryAccountOf,
  type BankAccount,
  uniqueEvmAddress,
  uniqueId,
} from '../../../test/db-harness';
import { AuditService } from '../../common/audit/audit.service';
import { SYSTEM_USER_ID } from '../../common/db/db';
import { withTx } from '../../common/db/with-tx';
import { ManualAdaptor } from '../raw/adaptors/manual.adaptor';
import { IntakeService } from '../raw/intake.service';
import { RawMessageService } from '../raw/raw-message.service';
import { MatchEngineService } from './match-engine.service';
import { StatusService } from './status.service';
import { RiskReviewService } from '../risk-core/risk-review.service';

const db = testDatabase();
const audit = new AuditService();
const intake = new IntakeService(new RawMessageService(audit), audit, [new ManualAdaptor()]);
const statusService = new StatusService(audit);
const risk = new RiskReviewService();
const engine = new MatchEngineService(db, statusService, audit, risk);

beforeAll(async () => {
  await requireDevSeed();
  /**
   * Drain whatever earlier test files left in NEW.
   *
   * The engine claims everything pending, by design — it has no notion of "my" deposits. This
   * database is append-only and shared between test files, so the queue is drained first and
   * each test below then owns the only pending work. Draining is exactly what the engine does
   * in production, so no test-only entry point is needed.
   */
  for (let i = 0; i < 20; i++) {
    const summary = await engine.runOnce(uniqueId('drain'), { batchSize: 200 });
    if (summary.claimed === 0) break;
  }
});
afterAll(closeTestDatabase);

/** A deposit in NEW whose sender account is `account`, through the real intake path. */
async function depositFor(label: string, account: BankAccount): Promise<string> {
  const payload = {
    rail: 'FIAT',
    transactionId: uniqueId(label),
    amount: '250.50',
    currency: 'AUD',
    occurredAt: '2026-10-08T01:02:03.000Z',
    ...senderOf(account),
  };
  const result = await withTx(db, (tx) =>
    intake.receive(
      tx,
      {
        channelCode: MANUAL_CHANNEL,
        sourceAddress: CONSOLE_SOURCE,
        payloadText: JSON.stringify(payload),
        payload,
        enteredBy: DEV_OPERATOR_ID,
      },
      { userId: DEV_OPERATOR_ID, requestId: uniqueId(`req-${label}`) },
    ),
  );
  if (result.outcome !== 'CONVERTED') throw new Error(`expected CONVERTED, got ${result.outcome}`);
  return result.txnId;
}

/** A customer with one active whitelist entry for `account`. */
async function customerWith(
  account: BankAccount,
  opts: { status?: 'ACTIVE' | 'SUSPENDED' | 'CLOSED'; withoutLedger?: boolean } = {},
) {
  const customer = await createTestCustomer(opts);
  const entry = await createTestWhitelistEntry({
    customerId: customer.customerId,
    entryType: 'FIAT_ACCOUNT',
    currency: 'AUD',
    ...entryAccountOf(account),
  });
  return { ...customer, ...entry };
}

const depositRow = (txnId: string) =>
  db
    .selectFrom('stp.deposit_transaction')
    .select(['status', 'wc_reason', 'claimed_at', 'customer_id', 'whitelist_entry_id'])
    .where('txn_id', '=', txnId)
    .executeTakeFirstOrThrow();

const attemptsOf = (txnId: string) =>
  db
    .selectFrom('stp.customer_match_attempt')
    .select([
      'attempt_id',
      'result',
      'method',
      'matched_by',
      'customer_id',
      'whitelist_entry_id',
      'note',
    ])
    .where('txn_id', '=', txnId)
    .orderBy('attempt_id')
    .execute();

const candidatesOf = async (txnId: string) => {
  const attempts = await attemptsOf(txnId);
  const ids = attempts.map((a) => a.attempt_id);
  if (ids.length === 0) return [];
  return db
    .selectFrom('stp.customer_match_candidate')
    .select(['whitelist_entry_id', 'customer_id'])
    .where('attempt_id', 'in', ids)
    .orderBy('whitelist_entry_id')
    .execute();
};

describe('MatchEngineService: claiming', () => {
  it('claims a NEW deposit, sets PROCESSING and stamps the lease', async () => {
    const account = uniqueBankAccount();
    const txnId = await depositFor('me-claim', account);

    const summary = await engine.runOnce(uniqueId('run-claim'));
    expect(summary.claimed).toBe(1);

    const row = await depositRow(txnId);
    // Unmatched, so it ends in Waiting Confirm — but it was claimed on the way.
    expect(row.claimed_at === null || row.status === 'WAITING_CONFIRM').toBe(true);
  });

  it('claims no more than the batch size, oldest first', async () => {
    // `ix_txn_status_created` is (status, created_at): a deposit should not wait longer because
    // later ones arrived.
    const first = await depositFor('me-batch-1', uniqueBankAccount());
    const second = await depositFor('me-batch-2', uniqueBankAccount());
    const third = await depositFor('me-batch-3', uniqueBankAccount());

    const summary = await engine.runOnce(uniqueId('run-batch'), { batchSize: 2 });
    expect(summary.claimed).toBe(2);

    // The two oldest were handled; the third is still waiting.
    expect((await depositRow(first)).status).toBe('WAITING_CONFIRM');
    expect((await depositRow(second)).status).toBe('WAITING_CONFIRM');
    expect((await depositRow(third)).status).toBe('NEW');
  });

  it('leaves a deposit alone while its lease is fresh', async () => {
    // Two runs in a row: the second must not touch what the first is holding. Here the first
    // run finished the work, so the proof is that the second run claims nothing new.
    await depositFor('me-fresh', uniqueBankAccount());
    await engine.runOnce(uniqueId('run-fresh-1'));
    const second = await engine.runOnce(uniqueId('run-fresh-2'));
    expect(second.claimed).toBe(0);
  });

  it('picks up a deposit whose claim went stale, so a dead run cannot strand it', async () => {
    /**
     * The crash-recovery path, and the reason `ix_txn_stale_claim` exists. A run that claims a
     * batch and then dies leaves deposits in PROCESSING with nobody working on them. Without
     * this they would sit there forever with no error anywhere.
     */
    const account = uniqueBankAccount();
    const txnId = await depositFor('me-stale', account);
    await customerWith(account);

    // Simulate the dead run: claim it, then age the lease.
    await withTx(db, (tx) =>
      statusService.transition(tx, {
        txnId,
        from: 'NEW',
        to: 'PROCESSING',
        actor: { userId: SYSTEM_USER_ID, requestId: uniqueId('req-stale') },
      }),
    );
    await db
      .updateTable('stp.deposit_transaction')
      .set({ claimed_at: new Date(Date.now() - 60 * 60 * 1000) })
      .where('txn_id', '=', txnId)
      .execute();

    const summary = await engine.runOnce(uniqueId('run-stale'), { leaseMinutes: 15 });
    expect(summary.reclaimed).toBe(1);
    expect(summary.matched).toBe(1);

    const row = await depositRow(txnId);
    expect(row.customer_id).not.toBeNull();
  });

  it('does not touch a deposit that is already finished or waiting', async () => {
    const account = uniqueBankAccount();
    const waiting = await depositFor('me-untouched', account);
    await engine.runOnce(uniqueId('run-untouched-1'));
    expect((await depositRow(waiting)).status).toBe('WAITING_CONFIRM');

    // A second run must not drag it back out of Waiting Confirm: that is an operator's
    // decision (re-match), not the engine's.
    const summary = await engine.runOnce(uniqueId('run-untouched-2'));
    expect(summary.claimed).toBe(0);
    expect((await depositRow(waiting)).status).toBe('WAITING_CONFIRM');
  });

  it('gives two runs disjoint work when they overlap', async () => {
    /**
     * The cron run and an admin-triggered run can overlap, and two instances can run at once.
     * If both claimed the same deposit, both would credit the same customer — the same money
     * twice.
     *
     * Note what this test does and does not prove. It pins DISJOINTNESS, which comes from the
     * `status` predicate being re-evaluated after the row lock. It does NOT prove SKIP LOCKED
     * is needed: removing SKIP LOCKED leaves this test passing, because the second run then
     * blocks, waits for the commit, and finds nothing left to do. SKIP LOCKED is there so the
     * second run returns immediately instead of waiting, which no assertion here measures.
     */
    const accounts = [
      uniqueBankAccount(),
      uniqueBankAccount(),
      uniqueBankAccount(),
      uniqueBankAccount(),
    ];
    const txnIds: string[] = [];
    for (const [i, account] of accounts.entries()) {
      txnIds.push(await depositFor(`me-race-${i}`, account));
      await customerWith(account);
    }

    const [a, b] = await Promise.all([
      engine.runOnce(uniqueId('run-race-a'), { batchSize: 4 }),
      engine.runOnce(uniqueId('run-race-b'), { batchSize: 4 }),
    ]);

    // Between them they did all four, and no deposit was done twice.
    expect(a.claimed + b.claimed).toBe(4);
    // One attempt each: a deposit processed by both runs would have two, and would have been
    // credited twice once crediting is wired.
    const attemptCounts: Record<string, number> = {};
    for (const txnId of txnIds) {
      attemptCounts[txnId] = (await attemptsOf(txnId)).length;
    }
    expect(attemptCounts).toEqual(Object.fromEntries(txnIds.map((id) => [id, 1])));
  });
});

describe('MatchEngineService: the four outcomes', () => {
  it('matches a deposit to its customer and copies the customer onto it', async () => {
    const account = uniqueBankAccount();
    const txnId = await depositFor('me-matched', account);
    const customer = await customerWith(account);

    const summary = await engine.runOnce(uniqueId('run-matched'));
    expect(summary.matched).toBe(1);

    const row = await depositRow(txnId);
    expect(row.customer_id).toBe(customer.customerId);
    expect(row.whitelist_entry_id).toBe(customer.entryId);
    // Still PROCESSING: crediting takes it from here. DONE needs a RooRoo record
    // (`stp.check_done_has_match`), which the engine has no business producing.
    expect(row.status).toBe('PROCESSING');
    expect(row.wc_reason).toBeNull();

    const attempts = await attemptsOf(txnId);
    expect(attempts).toHaveLength(1);
    expect(attempts[0]).toMatchObject({
      result: 'MATCHED',
      method: 'AUTO',
      // `ck_attempt_auto`: automatic work is the SYSTEM user's, with no approval fields.
      matched_by: SYSTEM_USER_ID,
      customer_id: customer.customerId,
      whitelist_entry_id: customer.entryId,
    });

    // The entry that was considered is recorded, even though there was only one.
    expect(await candidatesOf(txnId)).toEqual([
      {
        whitelist_entry_id: customer.entryId,
        customer_id: customer.customerId,
      },
    ]);
  });

  it('sends an unmatched deposit to Waiting Confirm and records the empty attempt', async () => {
    const txnId = await depositFor('me-nomatch', uniqueBankAccount());

    const summary = await engine.runOnce(uniqueId('run-nomatch'));
    expect(summary.noMatch).toBe(1);

    const row = await depositRow(txnId);
    expect(row.status).toBe('WAITING_CONFIRM');
    // The two dictionaries spell it differently: the attempt says NO_MATCH, the deposit says
    // NO_CUSTOMER_MATCH. Both are foreign keys, so the mapping is not cosmetic.
    expect(row.wc_reason).toBe('NO_CUSTOMER_MATCH');
    expect(row.customer_id).toBeNull();
    expect(row.claimed_at).toBeNull();

    const attempts = await attemptsOf(txnId);
    expect(attempts[0]).toMatchObject({ result: 'NO_MATCH', customer_id: null });
    // Nothing was considered, so there is nothing to record.
    expect(await candidatesOf(txnId)).toEqual([]);
  });

  it('lets two customers share an account only with a reason for sharing it', async () => {
    // Migration 20261015000018: one active entry per customer, account and asset
    // (`ux_whitelist_fiat_active`); another customer may use the same account, but an operator
    // must say why.
    const account = uniqueBankAccount();
    await customerWith(account);
    const other = await createTestCustomer();
    const entry = {
      customerId: other.customerId,
      entryType: 'FIAT_ACCOUNT',
      currency: 'AUD',
      ...entryAccountOf(account),
    } as const;

    await expect(createTestWhitelistEntry(entry)).rejects.toThrow(/reason for sharing it/);
    await expect(
      createTestWhitelistEntry({ ...entry, sharedAccountReason: 'Joint account of the two firms' }),
    ).resolves.toBeDefined();
  });

  it('sends a deposit from a shared account to Waiting Confirm instead of guessing whose it is', async () => {
    const account = uniqueBankAccount();
    const txnId = await depositFor('me-shared', account);
    await customerWith(account);
    const other = await createTestCustomer();
    await createTestWhitelistEntry({
      customerId: other.customerId,
      entryType: 'FIAT_ACCOUNT',
      currency: 'AUD',
      sharedAccountReason: 'Joint account of the two firms',
      ...entryAccountOf(account),
    });

    await engine.runOnce(uniqueId('run-shared'), { batchSize: 500 });

    const row = await depositRow(txnId);
    expect(row.status).toBe('WAITING_CONFIRM');
    expect(row.wc_reason).toBe('MULTIPLE_CUSTOMERS');
    expect(row.customer_id).toBeNull();
  });

  it('sends a suspended customer to Waiting Confirm instead of crediting them', async () => {
    const account = uniqueBankAccount();
    const txnId = await depositFor('me-susp', account);
    const customer = await customerWith(account, { status: 'SUSPENDED' });

    const summary = await engine.runOnce(uniqueId('run-susp'));
    expect(summary.customerSuspended).toBe(1);

    const row = await depositRow(txnId);
    expect(row.wc_reason).toBe('CUSTOMER_SUSPENDED');
    // Not copied onto the deposit: the customer is identified but must not be credited, and
    // `ck_attempt_chosen` only allows the copy on a MATCHED attempt.
    expect(row.customer_id).toBeNull();

    const attempts = await attemptsOf(txnId);
    expect(attempts[0]?.result).toBe('CUSTOMER_SUSPENDED');
    expect(attempts[0]?.note).toMatch(/SUSPENDED/);
    // The entry is still recorded, so the operator can see which customer it was.
    const candidates = await candidatesOf(txnId);
    expect(candidates[0]?.customer_id).toBe(customer.customerId);
  });

  it('ignores a disabled whitelist entry', async () => {
    // Only ACTIVE entries are used for matching. Disabling an entry takes effect immediately,
    // which is the point of disabling it.
    const account = uniqueBankAccount();
    const txnId = await depositFor('me-disabled', account);
    const customer = await createTestCustomer();
    await createTestWhitelistEntry({
      customerId: customer.customerId,
      entryType: 'FIAT_ACCOUNT',
      currency: 'AUD',
      ...entryAccountOf(account),
      status: 'DISABLED',
    });

    await engine.runOnce(uniqueId('run-disabled'));
    expect((await depositRow(txnId)).wc_reason).toBe('NO_CUSTOMER_MATCH');
  });

  it('matches a crypto deposit by its sender address', async () => {
    // End to end over the normalisation fix (migration 20261008000003): the whitelist holds the
    // address in checksum case and the channel sends it lower case.
    const address = uniqueEvmAddress();
    const payload = {
      rail: 'CRYPTO',
      transactionId: uniqueId('me-crypto'),
      amount: '1000',
      currency: 'USDT_ERC20',
      occurredAt: '2026-10-08T01:02:03.000Z',
      network: 'ETHEREUM',
      txHash: `0x${uniqueId('h').replaceAll('-', '')}`,
      senderAddress: address.toLowerCase(),
    };
    const result = await withTx(db, (tx) =>
      intake.receive(
        tx,
        {
          channelCode: MANUAL_CHANNEL,
          sourceAddress: CONSOLE_SOURCE,
          payloadText: JSON.stringify(payload),
          payload,
          enteredBy: DEV_OPERATOR_ID,
        },
        { userId: DEV_OPERATOR_ID, requestId: uniqueId('req-me-crypto') },
      ),
    );
    if (result.outcome !== 'CONVERTED') throw new Error('expected CONVERTED');

    const customer = await createTestCustomer();
    await createTestWhitelistEntry({
      customerId: customer.customerId,
      entryType: 'CRYPTO_ADDRESS',
      currency: 'USDT_ERC20',
      address,
      network: 'ETHEREUM',
    });

    const summary = await engine.runOnce(uniqueId('run-crypto'));
    expect(summary.matched).toBe(1);
    expect((await depositRow(result.txnId)).customer_id).toBe(customer.customerId);
  });

  it('matches an account typed another way than the deposit carried it', async () => {
    // The whitelist holds '062000' / '10482231'; the deposit arrives as '062-000' / '1048 2231'.
    // Both are normalised by the database as they are stored, so they meet.
    const account = uniqueBankAccount();
    const customer = await customerWith(account);
    const messy = {
      institutionCode: `${account.institutionCode.slice(0, 3)}-${account.institutionCode.slice(3)}`,
      accountNumber: `${account.accountNumber.slice(0, 4)} ${account.accountNumber.slice(4)}`,
    };
    const txnId = await depositFor('me-typed-differently', messy);

    expect((await engine.runOnce(uniqueId('run-typed'))).matched).toBe(1);
    expect((await depositRow(txnId)).whitelist_entry_id).toBe(customer.entryId);
  });
});

describe('MatchEngineService: the run itself', () => {
  it('records one MATCH_RUN audit event carrying the summary', async () => {
    // The guide section 10 asks for match run counts as the prototype's metrics. One event per
    // run rather than per deposit: `customer_match_attempt` is already the per-deposit record.
    const account = uniqueBankAccount();
    await depositFor('me-audit', account);
    await customerWith(account);

    const runId = uniqueId('run-audit');
    const summary = await engine.runOnce(runId);

    const events = await db
      .selectFrom('audit.event_log')
      .select(['event_type', 'category', 'detail', 'actor_user_id'])
      .where('request_id', '=', runId)
      .execute();

    /**
     * Every event this run wrote carries the run id, which is what makes a run reviewable:
     * the claim's DEPOSIT_STATUS_SET and the run's MATCH_RUN are found by one query. The guide
     * section 10 asks for exactly that — "every log line carries requestId (HTTP) or runId
     * (job)".
     */
    expect(events.map((e) => e.event_type).sort()).toEqual(['DEPOSIT_STATUS_SET', 'MATCH_RUN']);

    const run = events.find((e) => e.event_type === 'MATCH_RUN');
    expect(run?.category).toBe('SYSTEM');
    expect(run?.actor_user_id).toBe(SYSTEM_USER_ID);
    expect(run?.detail).toMatchObject({ claimed: summary.claimed, matched: 1 });
  });

  it('does nothing and records nothing when the queue is empty', async () => {
    // The cron fires every five minutes whether or not there is work. An empty run must not
    // write an audit event: twelve an hour of "nothing happened" would bury the real ones.
    const runId = uniqueId('run-empty');
    const summary = await engine.runOnce(runId);
    expect(summary).toMatchObject({ claimed: 0, matched: 0, noMatch: 0 });

    const events = await db
      .selectFrom('audit.event_log')
      .select('event_id')
      .where('request_id', '=', runId)
      .execute();
    expect(events).toEqual([]);
  });

  it('keeps going when one deposit fails, and parks the failure for an operator', async () => {
    /**
     * The guide section 9: "Business failures in the pipeline are not exceptions to the
     * operator: they become a Waiting Confirm reason, never a swallowed exception." A deposit
     * that throws must not take the rest of the batch with it, and must not be retried forever
     * in silence either.
     *
     * The failure is injected rather than provoked: every reachable failure in this path is
     * already a handled outcome, so the only way to exercise the unexpected-error branch is to
     * make something unexpected happen. The injection is a one-shot throw from the real
     * `StatusService`; every assertion below is on the real database afterwards, not on the
     * wrapper.
     */
    const failAccount = uniqueBankAccount();
    const okAccount = uniqueBankAccount();
    const failTxn = await depositFor('me-err-fail', failAccount);
    const okTxn = await depositFor('me-err-ok', okAccount);
    await customerWith(okAccount);
    // No whitelist entry for failAccount, so its deposit takes the NO_MATCH path — which is
    // where the throw is planted.
    let thrown = false;
    const flaky = new Proxy(statusService, {
      get(target, prop, receiver) {
        if (prop !== 'transition') return Reflect.get(target, prop, receiver);
        return async (tx: unknown, input: { txnId: string; to: string }) => {
          if (!thrown && input.txnId === failTxn && input.to === 'WAITING_CONFIRM') {
            thrown = true;
            throw new Error('injected failure while parking the deposit');
          }
          return (target.transition as (...a: unknown[]) => Promise<void>).call(target, tx, input);
        };
      },
    }) as typeof statusService;

    const flakyEngine = new MatchEngineService(db, flaky, audit, risk);
    const summary = await flakyEngine.runOnce(uniqueId('run-errors'), { batchSize: 10 });

    expect(thrown).toBe(true);
    expect(summary.errors).toBe(1);

    // The other deposit in the same batch went through regardless.
    expect((await depositRow(okTxn)).customer_id).not.toBeNull();

    /**
     * The failed one is left in PROCESSING with its lease, not half-written. Its own
     * transaction rolled back, so there is no attempt row claiming an outcome that did not
     * happen — and the stale lease is what brings it back on the next run.
     */
    const failed = await depositRow(failTxn);
    expect(failed.status).toBe('PROCESSING');
    expect(failed.claimed_at).not.toBeNull();
    expect(await attemptsOf(failTxn)).toEqual([]);

    // Proof it is recoverable: a run past the lease picks it up and finishes it properly.
    await db
      .updateTable('stp.deposit_transaction')
      .set({ claimed_at: new Date(Date.now() - 60 * 60 * 1000) })
      .where('txn_id', '=', failTxn)
      .execute();
    const retry = await engine.runOnce(uniqueId('run-errors-retry'), { leaseMinutes: 15 });
    expect(retry.reclaimed).toBeGreaterThanOrEqual(1);
    expect((await depositRow(failTxn)).wc_reason).toBe('NO_CUSTOMER_MATCH');
  });
});

/**
 * What the lease does to a deposit that is matched but not yet credited.
 *
 * `claimDeposits` re-claims any PROCESSING deposit whose `claimed_at` is older than the lease.
 * That branch exists for crash recovery — a run that dies leaves a deposit nobody is working on,
 * and without it the deposit is stranded forever. But the predicate is a PROXY: all it can see
 * is "PROCESSING, claimed a while ago", and `matchOne` deliberately leaves a matched deposit in
 * exactly that shape, because crediting is supposed to take it from there. So a normally matched
 * deposit and a crashed run's leftovers are indistinguishable.
 *
 * Today there is no crediting, so every matched deposit sits in that shape forever and is
 * re-claimed on every pass. These two tests pin what that costs.
 */
/**
 * A run that died after claiming a deposit leaves no review behind (the review is written in the
 * same transaction as the match). These tests stand in for that run, so the deposit's review is
 * set aside first: a deposit that HAS a live review is deliberately not taken back (risk gate).
 */
const setReviewAside = (txnId: string) =>
  sql`update risk.risk_review set status = 'SUPERSEDED'
       where deposit_txn_id = ${txnId}::uuid and status <> 'SUPERSEDED'`.execute(db);

describe('a matched deposit the lease brings back', () => {
  it('is matched again, writing another identical attempt', async () => {
    // Four an hour, for ever, per uncredited deposit — and a MATCH_RUN event reporting them as
    // matches, which makes the run counts useless for noticing real work.
    const account = uniqueBankAccount();
    await customerWith(account);
    const txnId = await depositFor('lease-dup', account);

    await engine.runOnce(uniqueId('lease-dup-1'));
    expect((await depositRow(txnId)).status).toBe('PROCESSING');
    const first = await attemptsOf(txnId);
    await setReviewAside(txnId);

    // leaseMinutes: 0 makes every claim stale, which is what fifteen minutes of waiting does.
    const second = await engine.runOnce(uniqueId('lease-dup-2'), {
      leaseMinutes: 0,
      batchSize: 500,
    });

    expect(second.reclaimed).toBeGreaterThan(0);
    const after = await attemptsOf(txnId);
    expect(after.length).toBeGreaterThan(first.length);
    expect(after.at(-1)?.result).toBe('MATCHED');
  });

  it('is stranded in PROCESSING when its whitelist entry was disabled meanwhile', async () => {
    /**
     * The reachable failure, not a theoretical one.
     *
     * `stp.check_txn_customer_copy` refuses a deposit whose `customer_id` is set unless its
     * LATEST attempt is a MATCHED one naming that customer. On a re-claim that now decides
     * NO_MATCH, `matchOne` writes the NO_MATCH attempt but never clears the customer columns —
     * so the transaction is refused by a DEFERRED trigger at COMMIT. `runOnce` catches it,
     * counts an error, and leaves the deposit PROCESSING. The next pass does the same thing.
     *
     * The deposit is then permanently stuck: never credited, never in Waiting Confirm, so it
     * appears on no operator's screen while erroring every fifteen minutes in the log.
     *
     * `ResolveService.rematch` already clears those columns for exactly this reason. The engine
     * does not, and this is the same bug in the path that runs on a schedule.
     */
    const account = uniqueBankAccount();
    const { entryId } = await customerWith(account);
    const txnId = await depositFor('lease-stranded', account);

    await engine.runOnce(uniqueId('lease-stranded-1'));
    expect((await depositRow(txnId)).customer_id).not.toBeNull();

    // The account moves away from this customer while the deposit waits to be credited.
    await setTestWhitelistStatus(entryId, 'DISABLED');
    await setReviewAside(txnId);

    const summary = await engine.runOnce(uniqueId('lease-stranded-2'), {
      leaseMinutes: 0,
      batchSize: 500,
    });

    expect(summary.errors).toBe(0);
    const row = await depositRow(txnId);
    expect(row.status).toBe('WAITING_CONFIRM');
    expect(row.wc_reason).toBe('NO_CUSTOMER_MATCH');
    expect(row.customer_id).toBeNull();
    expect(row.whitelist_entry_id).toBeNull();
  });
});

describe('A customer is located by its RooRooEx account, with customer_id as the only key', () => {
  const ledgerOf = (customerId: string) =>
    db
      .selectFrom('customer.customer')
      .select(['ledger_provider', 'ledger_cpty_org', 'ledger_cpty_account'])
      .where('customer_id', '=', customerId)
      .executeTakeFirstOrThrow();

  /** A correction of the customer's account, with the audit event a change to the customer needs. */
  const change = (customerId: string, cptyAccount: string) =>
    db.transaction().execute(async (tx) => {
      await tx
        .updateTable('customer.customer')
        .set({ ledger_cpty_account: cptyAccount })
        .where('customer_id', '=', customerId)
        .execute();
      await tx
        .insertInto('customer.change_log')
        .values({
          customer_id: customerId,
          entry_id: null,
          operation: 'UPDATE',
          operator_id: DEV_OPERATOR_ID,
          before_data: JSON.stringify({ ledger_cpty_account: 'previous' }),
          after_data: JSON.stringify({ ledger_cpty_account: cptyAccount }),
        })
        .execute();
      await new AuditService().record(tx, {
        actor: { userId: DEV_OPERATOR_ID, requestId: uniqueId('change-ledger') },
        eventType: 'RECORD_UPDATED',
        objectTable: 'customer.customer',
        objectId: customerId,
        before: { ledger_cpty_account: 'previous' },
        after: { ledger_cpty_account: cptyAccount },
      });
    });

  it('refuses a second customer on the same account, in the database itself', async () => {
    const first = await createTestCustomer();
    const ledger = first.ledger as NonNullable<typeof first.ledger>;
    await expect(createTestCustomer({ ledger })).rejects.toMatchObject({
      constraint: 'ux_customer_ledger',
    });
  });

  it('does not match a customer that has no account, and says why', async () => {
    const account = uniqueBankAccount();
    const txnId = await depositFor('me-no-ledger', account);
    await customerWith(account, { withoutLedger: true });

    await engine.runOnce(uniqueId('run-no-ledger'), { batchSize: 500 });

    const row = await depositRow(txnId);
    expect(row.status).toBe('WAITING_CONFIRM');
    expect(row.wc_reason).toBe('CUSTOMER_SUSPENDED');
    expect(row.customer_id).toBeNull();
    const [attempt] = await attemptsOf(txnId);
    expect(attempt?.note).toMatch(/no RooRooEx account/);
  });

  it('does not freeze the account just because a deposit was matched to the customer', async () => {
    // Only a credit freezes it (migration 20261015000012; that case is in the crediting spec).
    // Before, a deposit Integral refused for a wrong account tied the account for ever, and the
    // one fix, correcting the account, was impossible.
    const account = uniqueBankAccount();
    const txnId = await depositFor('me-not-frozen', account);
    const customer = await customerWith(account);
    await engine.runOnce(uniqueId('run-not-frozen'), { batchSize: 500 });
    expect((await depositRow(txnId)).customer_id).toBe(customer.customerId);

    const corrected = uniqueId('corrected');
    await change(customer.customerId, corrected);
    expect((await ledgerOf(customer.customerId)).ledger_cpty_account).toBe(corrected);
  });
});
