import { Inject, Injectable, Logger } from '@nestjs/common';
import { isPositiveAmount } from '@stp/shared';
import {
  integralTicket,
  type Ledger,
  type RooRooExClient,
  type TransferResult,
} from '@stp/rooroo-ex-client';
import { AuditService, type AuditActor } from '../../common/audit/audit.service';
import type { Database, Tx } from '../../common/db/db';
import { DATABASE, SYSTEM_USER_ID } from '../../common/db/db';
import { withTx } from '../../common/db/with-tx';
import { APP_CONFIG, type AppConfig } from '../../config/app-config';
import { depositDisagreement } from '../history-events/event-agreement';
import { TransferEventLookup, type EventLookup } from '../history-events/transfer-event-lookup.service';
import { ROOROO_EX_CLIENT } from '../rooroo-ex/rooroo-ex.module';
import {
  insertCallLog,
  insertDepositMatch,
  insertNotSentCall,
  insertRooRooRecord,
  lockCreditCandidates,
  lockStillProcessing,
  lockStuckDeposits,
  markAttemptStarted,
  nextQueryAttempt,
  type CreditCandidate,
  type StuckDeposit,
} from './crediting.repository';
import { upsertLedgerBalance } from './ledger-balance.repository';
import { LedgerBalanceService } from './ledger-balance.service';
import { StatusService } from './status.service';
import { RiskReviewService } from '../risk-core/risk-review.service';

/** What one crediting run did. Logged, and recorded as audit detail. */
export interface CreditingRunSummary {
  readonly claimed: number;
  readonly done: number;
  readonly unconfirmed: number;
  readonly rejected: number;
  readonly unknown: number;
  readonly notSent: number;
  /** Not sent at all: no ledger, or no currency mapping. */
  readonly refused: number;
  /** Matched deposits handed to an operator because crediting them again is not safe. */
  readonly stuck: number;
  readonly errors: number;
}

/** Credits are sent one at a time; each may wait up to 30 s for a fresh OTP step. */
const BATCH_SIZE = 10;
/** As the match engine's lease: an attempt older than this with no answer is abandoned. */
const LEASE_MINUTES = 15;

/**
 * Crediting (上分): matched deposits are credited to the customer's ledger on RooRooEx.
 *
 * The developer guide §7 steps, adapted to Integral, outside any DB transaction:
 *   1. Claim: raise `retry_count` (attempt started) and commit.
 *   2. Ask the client to deposit; just before it sends, record the external transaction id
 *      (audit `ROOROO_CALLED`, committed).
 *   3. Record every call (`stp.rooroo_call_log`), then by outcome:
 *        CONFIRMED            → `rooroo_record` + `deposit_match` → DONE
 *        APPLIED_UNCONFIRMED  → Waiting Confirm, ROOROO_DEPOSIT_FAILED (credited; needs the id)
 *        REJECTED / NOT_SENT  → Waiting Confirm, ROOROO_DEPOSIT_FAILED (a retry is safe)
 *        UNKNOWN              → Integral's events are read for the external transaction id: found
 *                               and agreeing → DONE (source EVENT_QUERY); otherwise Waiting Confirm,
 *                               ROOROO_DEPOSIT_FAILED (never resent)
 *
 * Integral confirms a credit in the answer to the credit itself (its own `transactionId` and the
 * currency it booked), so there is no second call: the `rooroo_record` of a confirmed credit
 * points at the `CREATE_DEPOSIT` call, with source `TRANSFER_RESPONSE`. We cannot look a credit up
 * by our reference (no permission on `accountEvents`), so the guide's "look it up first, then
 * maybe retry" for an unknown outcome becomes its stated fallback: an operator decides. Nothing
 * here ever resends a credit whose outcome is not known to be a refusal.
 */
@Injectable()
export class CreditingService {
  private readonly log = new Logger(CreditingService.name);

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(ROOROO_EX_CLIENT) private readonly client: RooRooExClient,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly status: StatusService,
    private readonly audit: AuditService,
    /** Reads Integral's events to learn what became of a credit whose answer was lost. */
    private readonly lookup: TransferEventLookup,
    /** Refreshed (best effort) for an account whose credit was found through the events. */
    private readonly ledgerBalances: LedgerBalanceService,
    /** Asks for a risk review when an operator's retry puts a deposit back in front of crediting. */
    private readonly risk: RiskReviewService,
  ) {}

  /**
   * `reopen` is an operator's "try again" on a deposit in Waiting Confirm: the move back to
   * PROCESSING happens in the SAME transaction that claims it for crediting, so there is no
   * moment when it is PROCESSING and unclaimed for the schedule to park again. `resend` also
   * allows another attempt after an unknown outcome, and skips the sweep that would park it.
   */
  async runOnce(
    runId: string,
    options: {
      readonly onlyTxnId?: string;
      readonly reopen?: { readonly actor: AuditActor; readonly note: string };
      readonly resend?: boolean;
    } = {},
  ): Promise<CreditingRunSummary> {
    const actor: AuditActor = options.reopen?.actor ?? { userId: SYSTEM_USER_ID, requestId: runId };
    const counts = {
      claimed: 0,
      done: 0,
      unconfirmed: 0,
      rejected: 0,
      unknown: 0,
      notSent: 0,
      refused: 0,
      stuck: 0,
      errors: 0,
    };

    if (!options.resend) counts.stuck = await this.sweepStuck(actor);

    const claimed = await withTx(this.db, async (tx) => {
      const ready: {
        candidate: CreditCandidate;
        attempt: number;
        ledger: Ledger;
        currency: string;
      }[] = [];
      if (options.reopen && options.onlyTxnId) {
        await this.status.transition(tx, {
          txnId: options.onlyTxnId,
          from: 'WAITING_CONFIRM',
          to: 'PROCESSING',
          actor: options.reopen.actor,
          note: options.reopen.note,
        });
        // Same instruction: the existing approval stands and the deposit is claimed below.
        // Changed (an edited amount): a new review is opened and the deposit waits for it.
        await this.risk.open(tx, { kind: 'DEPOSIT', txnId: options.onlyTxnId });
      }
      for (const candidate of await lockCreditCandidates(
        tx,
        BATCH_SIZE,
        options.onlyTxnId,
        options.resend === true,
      )) {
        const refusal = this.refusalOf(candidate);
        if (refusal) {
          await this.toWaiting(tx, candidate.txnId, 'ROOROO_DEPOSIT_FAILED', refusal, actor);
          counts.refused += 1;
          continue;
        }
        const attempt = await markAttemptStarted(tx, candidate.txnId, candidate.retryCount);
        ready.push({
          candidate,
          attempt,
          ledger: candidate.ledger as Ledger,
          currency: this.config.roorooEx.currencyMap[candidate.currency] as string,
        });
      }
      return ready;
    });
    counts.claimed = claimed.length;

    for (const item of claimed) {
      try {
        const outcome = await this.creditOne(item, actor);
        counts[outcome] += 1;
      } catch (err) {
        // The attempt stays "started, not finished"; once its lease runs out the sweep hands it
        // to an operator. It is never retried automatically, because it may have been sent.
        counts.errors += 1;
        this.log.error(
          { runId, txnId: item.candidate.txnId, err },
          'crediting failed for one deposit',
        );
      }
    }

    if (counts.claimed + counts.refused + counts.stuck > 0) {
      this.log.log({ runId, ...counts }, 'crediting run finished');
    }
    return counts;
  }

  /** Why a matched deposit cannot be sent at all; null when it can. */
  private refusalOf(candidate: CreditCandidate): string | null {
    if (!candidate.ledger) {
      return 'Not credited: the customer has no RooRooEx account (provider, customer organisation, legal entity). Set it on the customer, then re-match.';
    }
    if (!this.config.roorooEx.currencyMap[candidate.currency]) {
      return `Not credited: currency ${candidate.currency} has no RooRooEx currency mapping (ROOROO_EX_CURRENCY_MAP).`;
    }
    if (!isPositiveAmount(trimDecimal(candidate.amount))) {
      return `Not credited: amount ${candidate.amount} cannot be sent as a decimal.`;
    }
    return null;
  }

  private async creditOne(
    item: { candidate: CreditCandidate; attempt: number; ledger: Ledger; currency: string },
    actor: AuditActor,
  ): Promise<'done' | 'unconfirmed' | 'rejected' | 'unknown' | 'notSent'> {
    const { candidate, attempt, ledger, currency } = item;
    const amount = trimDecimal(candidate.amount);

    const result = await this.client.deposit(
      {
        ledger,
        currency,
        amount,
        reference: candidate.txnId,
        // The deposit's own transaction number is Integral's external transaction id: its
        // unique reference for this movement. Sending the same one again is refused as a
        // duplicate instead of being booked twice, and the number can be found on both sides.
        externalTransactionId: candidate.providerTxnId,
        notes: `STP deposit ${candidate.providerTxnId}`,
      },
      {
        // Committed before anything is sent: if the process dies mid-call, the audit trail
        // still names the external transaction id an operator must look up on Integral.
        beforeSend: (externalTransactionId) =>
          withTx(this.db, (tx) =>
            this.audit.record(tx, {
              actor,
              eventType: 'ROOROO_CALLED',
              objectTable: 'stp.deposit_transaction',
              objectId: candidate.txnId,
              detail: { phase: 'sending', call: 'depositAmount', attempt, externalTransactionId },
            }),
          ),
      },
    );

    // An answer that never came: Integral's events say whether the credit happened. This reads
    // Integral, so it runs outside every transaction, and it never resends.
    if (result.outcome === 'UNKNOWN') return this.settleUnknown(item, result, actor);

    /**
     * The evidence is committed before anything else is written about a credit that happened.
     *
     * For a confirmed credit the next step inserts a `rooroo_record` and a `deposit_match`, and
     * either can be refused by the database. In one transaction, that refusal would roll back the
     * call log too — and the money is already on Integral. Committed on its own, the log
     * survives: the deposit is then found by `sweepStuck` as already credited and handed to an
     * operator, instead of vanishing without a trace.
     */
    const outcome =
      result.outcome === 'CONFIRMED'
        ? await withTx(this.db, (tx) => this.logAnswer(tx, item, result, actor)).then((evidence) =>
            withTx(this.db, (tx) => this.settle(tx, item, result, evidence, actor)),
          )
        : await withTx(this.db, async (tx) =>
            this.settle(tx, item, result, await this.logAnswer(tx, item, result, actor), actor),
          );
    this.log.log(
      {
        txnId: candidate.txnId,
        attempt,
        outcome: result.outcome,
        externalTransactionId: result.externalTransactionId,
      },
      'credit attempt finished',
    );
    return outcome;
  }

  /**
   * A credit whose answer never arrived. The deposit's external transaction id is looked up in
   * Integral's events:
   *   - found, and a Deposit in the currency and for the amount that were sent: the credit is
   *     proved. It is booked as DONE from that event;
   *   - found but different, not found, or the events could not be read: Waiting Confirm for a
   *     person, with the note saying which. Nothing is resent in any of these cases.
   * The lost answer is logged first, on its own, as for any credit.
   */
  private async settleUnknown(
    item: { candidate: CreditCandidate; attempt: number; ledger: Ledger; currency: string },
    result: Extract<TransferResult, { outcome: 'UNKNOWN' }>,
    actor: AuditActor,
  ): Promise<'done' | 'unknown'> {
    const { candidate, ledger, currency } = item;
    const ext = result.externalTransactionId;
    const lookup = await this.lookup.find({
      ledger,
      currency,
      externalTransactionId: ext,
      attemptedAt: result.calls[0]?.calledAt ?? new Date(),
    });
    await withTx(this.db, (tx) => this.logAnswer(tx, item, result, actor));

    let eventNote = this.eventNote(lookup, ext, {
      currency,
      amount: trimDecimal(candidate.amount),
    });
    if (lookup.kind === 'FOUND' && eventNote === null) {
      const booked = await this.bookFromEvent(
        {
          txnId: candidate.txnId,
          ledger,
          depositCurrency: candidate.currency,
          amount: trimDecimal(candidate.amount),
          externalTransactionId: ext,
        },
        lookup,
        actor,
      );
      if (booked === null) {
        this.log.log({ txnId: candidate.txnId, externalTransactionId: ext }, 'credit found in events');
        return 'done';
      }
      eventNote = booked;
    }
    await withTx(this.db, (tx) =>
      this.toWaiting(
        tx,
        candidate.txnId,
        'ROOROO_DEPOSIT_FAILED',
        `Outcome unknown (${result.reason}). ${eventNote ?? ''} Check Integral for externalTransactionId ${ext} before doing anything: sending again could credit twice.`,
        actor,
      ),
    );
    return 'unknown';
  }

  /**
   * What reading Integral's events found, in words for the Waiting Confirm note; null when it found
   * the credit and the event agrees with it (the caller then books it).
   */
  private eventNote(
    lookup: EventLookup,
    ext: string,
    sent: { readonly currency: string; readonly amount: string },
  ): string | null {
    switch (lookup.kind) {
      case 'UNAVAILABLE':
        return `Integral's events could not be read to check (${lookup.reason}).`;
      case 'ABSENT':
        return `Integral's events from ${lookup.fromDate} were read and none carries externalTransactionId ${ext}.`;
      case 'FOUND': {
        const why = depositDisagreement(lookup.event, sent);
        return why === null
          ? null
          : `Integral has an event for externalTransactionId ${ext} (transactionId ${lookup.event.transactionId}) but it is not this credit: ${why}.`;
      }
    }
  }

  /**
   * Books a credit that Integral's events prove: the call that read them, the `rooroo_record` made
   * from the event, the match, and DONE — one transaction. The event's own balance is not used: it
   * is from the broker's side. Afterwards the account's balances are refreshed, best effort.
   *
   * Returns null when it is booked, or the words for the note when the database refused (an event
   * id already recorded for another deposit, say): the deposit then goes to a person like any other
   * unproved one. It never throws.
   */
  private async bookFromEvent(
    deposit: {
      readonly txnId: string;
      readonly ledger: Ledger;
      /** The deposit's own spelling of the currency, which the record keeps. */
      readonly depositCurrency: string;
      readonly amount: string;
      readonly externalTransactionId: string;
    },
    lookup: Extract<EventLookup, { kind: 'FOUND' }>,
    actor: AuditActor,
  ): Promise<string | null> {
    const { event } = lookup;
    try {
      await withTx(this.db, async (tx) => {
        const callId = await insertCallLog(tx, {
          txnId: deposit.txnId,
          callType: 'QUERY_DEPOSIT',
          attempt: await nextQueryAttempt(tx, deposit.txnId),
          externalTransactionId: deposit.externalTransactionId,
          call: lookup.evidence,
        });
        const recordId = await insertRooRooRecord(tx, {
          rooRooDepositId: event.transactionId,
          callId,
          source: 'EVENT_QUERY',
          ledger: deposit.ledger,
          currency: deposit.depositCurrency,
          amount: deposit.amount,
          externalRef: null,
          confirmRef: null,
          creditedAt: event.createdDate,
          responseBody: event,
        });
        await insertDepositMatch(tx, {
          txnId: deposit.txnId,
          rooRooRecordId: recordId,
          mismatchFields: [],
          note: `Found in Integral's events by externalTransactionId ${deposit.externalTransactionId}`,
        });
        await this.status.transition(tx, {
          txnId: deposit.txnId,
          from: 'PROCESSING',
          to: 'DONE',
          actor,
          note: `Credited on RooRooEx, found in its events: transactionId ${event.transactionId} (externalTransactionId ${deposit.externalTransactionId})`,
        });
      });
    } catch (err) {
      this.log.error({ txnId: deposit.txnId, err }, 'booking a credit found in the events failed');
      return `Integral's events show this credit (transactionId ${event.transactionId}) but it could not be recorded here (${err instanceof Error ? err.message : String(err)}).`;
    }
    try {
      await this.ledgerBalances.refreshFor([deposit.ledger]);
    } catch (err) {
      this.log.warn({ txnId: deposit.txnId, err }, 'refreshing balances after a credit found in the events failed');
    }
    return null;
  }

  /**
   * Writes the audit event and every call the client made, and returns the call that is the
   * evidence of a confirmed credit (null when there is none). Nothing here can be refused for a
   * business reason, so it is safe to commit on its own.
   */
  private async logAnswer(
    tx: Tx,
    item: { candidate: CreditCandidate; attempt: number; ledger: Ledger; currency: string },
    result: TransferResult,
    actor: AuditActor,
  ): Promise<CreditEvidence | null> {
    const { candidate, attempt, currency } = item;
    const txnId = candidate.txnId;

    await this.audit.record(tx, {
      actor,
      eventType: 'ROOROO_CALLED',
      objectTable: 'stp.deposit_transaction',
      objectId: txnId,
      detail: {
        phase: 'answered',
        call: 'depositAmount',
        attempt,
        outcome: result.outcome,
        externalTransactionId: result.externalTransactionId,
      },
    });

    if (result.outcome === 'NOT_SENT') {
      await insertNotSentCall(tx, {
        txnId,
        attempt,
        externalTransactionId: result.externalTransactionId,
        reason: result.reason,
        request: {
          ledger: item.ledger,
          currency,
          amount: trimDecimal(candidate.amount),
          reference: txnId,
        },
      });
      return null;
    }

    // Every call the client made, in order. Today that is the transfer alone; a separate
    // verification call, if one is ever added, is the better evidence and takes over.
    let evidence: CreditEvidence | null = null;
    for (const call of result.calls) {
      const callId = await insertCallLog(tx, {
        txnId,
        callType: call.kind === 'TRANSFER' ? 'CREATE_DEPOSIT' : 'CONFIRM_DEPOSIT',
        attempt,
        externalTransactionId: result.externalTransactionId,
        call,
      });
      if (call.kind === 'CONFIRM') {
        evidence = { callId, source: 'CONFIRM_RESPONSE', calledAt: call.calledAt };
      } else if (result.outcome === 'CONFIRMED' && !evidence) {
        evidence = { callId, source: 'TRANSFER_RESPONSE', calledAt: call.calledAt };
      }
    }
    return evidence;
  }

  /** Moves the deposit on from what the answer was. */
  private async settle(
    tx: Tx,
    item: { candidate: CreditCandidate; attempt: number; ledger: Ledger; currency: string },
    result: TransferResult,
    evidence: CreditEvidence | null,
    actor: AuditActor,
  ): Promise<'done' | 'unconfirmed' | 'rejected' | 'unknown' | 'notSent'> {
    const { candidate } = item;
    const txnId = candidate.txnId;

    if (result.outcome === 'NOT_SENT') {
      await this.toWaiting(
        tx,
        txnId,
        'ROOROO_DEPOSIT_FAILED',
        `Not sent to RooRooEx (${result.reason}). Nothing was credited; safe to retry.`,
        actor,
      );
      return 'notSent';
    }

    const ext = result.externalTransactionId;
    switch (result.outcome) {
      case 'REJECTED':
        await this.toWaiting(
          tx,
          txnId,
          'ROOROO_DEPOSIT_FAILED',
          `RooRooEx refused the credit (${result.reason}). Nothing was credited; safe to retry once the cause is fixed.`,
          actor,
        );
        return 'rejected';
      case 'UNKNOWN':
        await this.toWaiting(
          tx,
          txnId,
          'ROOROO_DEPOSIT_FAILED',
          `Outcome unknown (${result.reason}). Check Integral for externalTransactionId ${ext} before doing anything: sending again could credit twice.`,
          actor,
        );
        return 'unknown';
      case 'APPLIED_UNCONFIRMED':
        await this.toWaiting(
          tx,
          txnId,
          'ROOROO_DEPOSIT_FAILED',
          `Credited on RooRooEx as externalTransactionId ${ext}, but the answer gave no transaction id (${result.reason}). Confirm it on Integral and enter its transaction id; do not credit again.`,
          actor,
        );
        return 'unconfirmed';
      case 'CONFIRMED':
        break;
    }

    // Confirmed: compare what Integral booked with the deposit.
    const confirmed = result.confirmed;
    if (!evidence || !confirmed.eventId) {
      await this.toWaiting(
        tx,
        txnId,
        'ROOROO_DEPOSIT_FAILED',
        `Credited as externalTransactionId ${ext}, but the answer could not be used (transactionId ${confirmed.eventId ?? 'none'}). Confirm it on Integral and enter its transaction id; do not credit again.`,
        actor,
      );
      return 'unconfirmed';
    }
    const recordId = await insertRooRooRecord(tx, {
      // Integral's `transactionId` is the key a credit is known by here. The external id we sent
      // stays on the call log (`idempotency_key`) and has no relation to it.
      rooRooDepositId: confirmed.eventId,
      callId: evidence.callId,
      source: evidence.source,
      // The account the credit was made on, kept with the credit; `stp.check_match` compares it
      // with the customer's.
      ledger: item.ledger,
      // What was sent and accepted, in the deposit's own spelling: `stp.check_match` compares
      // them with the deposit's. Integral does not echo an amount to check against, and the
      // currency it booked it in stays in `response_body` and on the balance row.
      currency: candidate.currency,
      amount: trimDecimal(candidate.amount),
      externalRef: confirmed.ticket === txnId ? txnId : null,
      // There is no separate confirm call to name.
      confirmRef: null,
      creditedAt: confirmed.occurredAt,
      responseBody: confirmed.raw,
    });

    // The balance Integral reported replaces the one held locally for this ledger. It is Integral's
    // figure at the time of the answer, so it is stored as that and never recomputed.
    if (confirmed.balance !== null && confirmed.available !== null) {
      await upsertLedgerBalance(tx, {
        ledger: item.ledger,
        currency: confirmed.currency,
        balance: confirmed.balance,
        available: confirmed.available,
        source: 'DEPOSIT',
        sourceRecordId: recordId,
        asOf: evidence.calledAt,
      });
    }
    await insertDepositMatch(tx, {
      txnId,
      rooRooRecordId: recordId,
      mismatchFields: [],
      note: null,
    });

    await this.status.transition(tx, {
      txnId,
      from: 'PROCESSING',
      to: 'DONE',
      actor,
      note: `Credited on RooRooEx, transactionId ${confirmed.eventId} (externalTransactionId ${ext})`,
    });
    return 'done';
  }

  /**
   * Handles matched deposits that must not be credited again.
   *
   * Which deposits is decided in one short transaction; each is then settled on its own, because
   * Integral is read in between and no lock may be held across that. A deposit whose attempt was
   * lost or never finished is looked up in Integral's events: found and agreeing, it is booked as
   * DONE; otherwise it goes to a person. Nothing is ever sent again from here.
   */
  private async sweepStuck(actor: AuditActor): Promise<number> {
    const stuck = await withTx(this.db, (tx) =>
      lockStuckDeposits(tx, { limit: 50, leaseMinutes: LEASE_MINUTES }),
    );
    let handled = 0;
    for (const s of stuck) {
      try {
        if (await this.sweepOne(s, actor)) handled += 1;
      } catch (err) {
        // Left as it is: the next sweep looks at it again.
        this.log.error({ txnId: s.txnId, err }, 'sweeping one stuck deposit failed');
      }
    }
    return handled;
  }

  private async sweepOne(s: StuckDeposit, actor: AuditActor): Promise<boolean> {
    const ext = s.providerTxnId;
    const currency = this.config.roorooEx.currencyMap[s.currency];
    const amount = trimDecimal(s.amount);

    // A credit that was accepted but not recorded is for a person; the rest can be looked up.
    let eventNote = '';
    if (s.kind !== 'CREDITED' && s.ledger && currency) {
      const lookup = await this.lookup.find({
        ledger: s.ledger,
        currency,
        externalTransactionId: ext,
        attemptedAt: s.claimedAt ?? new Date(),
      });
      const note = this.eventNote(lookup, ext, { currency, amount });
      if (lookup.kind === 'FOUND' && note === null) {
        // Booked in its own transaction, which must still find the deposit PROCESSING.
        const gone = await withTx(this.db, async (tx) => !(await lockStillProcessing(tx, s.txnId)));
        if (gone) return false;
        const refused = await this.bookFromEvent(
          {
            txnId: s.txnId,
            ledger: s.ledger,
            depositCurrency: s.currency,
            amount,
            externalTransactionId: ext,
          },
          lookup,
          actor,
        );
        if (refused === null) return true;
        eventNote = ` ${refused}`;
      } else {
        eventNote = ` ${note ?? ''}`;
      }
    }

    return withTx(this.db, async (tx) => {
      if (!(await lockStillProcessing(tx, s.txnId))) return false;
      if (s.kind === 'CREDITED') {
        await this.toWaiting(
          tx,
          s.txnId,
          'ROOROO_DEPOSIT_FAILED',
          `Already credited on RooRooEx (externalTransactionId ${ext}) but not recorded here. Confirm it on Integral and enter its transaction id; do not credit again.`,
          actor,
        );
      } else if (s.kind === 'UNKNOWN') {
        await this.toWaiting(
          tx,
          s.txnId,
          'ROOROO_DEPOSIT_FAILED',
          `The outcome of an earlier credit (externalTransactionId ${ext}) is unknown.${eventNote} Check Integral before retrying: sending again could credit twice.`,
          actor,
        );
      } else {
        await this.toWaiting(
          tx,
          s.txnId,
          'ROOROO_DEPOSIT_FAILED',
          `Credit attempt ${s.attempt} started but never finished (the process stopped).${eventNote} Check Integral for a credit with ticket ${integralTicket(s.txnId)} (or externalTransactionId ${ext}) before retrying.`,
          actor,
        );
      }
      return true;
    });
  }

  private toWaiting(
    tx: Tx,
    txnId: string,
    reason: 'ROOROO_DEPOSIT_FAILED',
    note: string,
    actor: AuditActor,
  ): Promise<void> {
    return this.status.transition(tx, {
      txnId,
      from: 'PROCESSING',
      to: 'WAITING_CONFIRM',
      reason,
      note,
      actor,
    });
  }
}

/** The call whose answer proves a credit, and the `stp.dict_rooroo_source` that call is. */
interface CreditEvidence {
  readonly callId: string;
  readonly source: 'CONFIRM_RESPONSE' | 'TRANSFER_RESPONSE';
  /** When that call was made: the moment the balance in its answer was true. */
  readonly calledAt: Date;
}

/** `numeric(38,18)` as PostgreSQL returns it, without its trailing zeros: `25.500…0` → `25.5`. */
export function trimDecimal(value: string): string {
  if (!value.includes('.')) return value;
  return value.replace(/0+$/, '').replace(/\.$/, '');
}
