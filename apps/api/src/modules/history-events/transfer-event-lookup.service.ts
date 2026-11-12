import { Inject, Injectable, Logger } from '@nestjs/common';
import type { AccountEvent, CallRecord, Ledger } from '@stp/rooroo-ex-client';
import type { Database } from '../../common/db/db';
import { DATABASE } from '../../common/db/db';
import { withTx } from '../../common/db/with-tx';
import { AccountEventsService, utcDate } from '../account-events/account-events.service';
import { upsertEvents } from './history-event.repository';

/** What reading Integral's events said about one transfer. */
export type EventLookup =
  /** An event carries the transfer's external transaction id. Whether it is the transfer is for the caller to judge. */
  | { kind: 'FOUND'; event: AccountEvent; evidence: CallRecord; fromDate: string }
  /** The events were read and none carries it. */
  | { kind: 'ABSENT'; evidence: CallRecord; fromDate: string }
  /** The events could not be read, so nothing is known. */
  | { kind: 'UNAVAILABLE'; reason: string };

/**
 * Finds out whether a transfer whose answer never arrived is on Integral.
 *
 * Asks for the account's events (the transfer's currency, from the day before the attempt) and
 * looks for the one carrying the transfer's external transaction id — the only thing that ties an
 * event to a transaction of ours. Every event read is stored in the history table on the way, as
 * the sync would have stored it.
 *
 * It judges nothing: an event of the wrong type, amount or currency is still `FOUND`, because
 * "found but different" must be reported to a person and not mistaken for "absent". It touches
 * no balance and no transfer. Never throws.
 *
 * Call it outside any database transaction: it calls Integral.
 */
@Injectable()
export class TransferEventLookup {
  private readonly log = new Logger(TransferEventLookup.name);

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly events: AccountEventsService,
  ) {}

  async find(input: {
    readonly ledger: Ledger;
    readonly currency: string;
    readonly externalTransactionId: string;
    /** When the attempt was made; the search starts the day before, UTC. */
    readonly attemptedAt: Date;
  }): Promise<EventLookup> {
    const fromDate = utcDate(input.attemptedAt, 1);
    const answer = await this.events.fetch({
      ledger: input.ledger,
      currency: input.currency,
      fromDate,
    });
    if (!answer.ok) return { kind: 'UNAVAILABLE', reason: answer.reason };

    try {
      await withTx(this.db, (tx) => upsertEvents(tx, input.ledger, answer.events, new Date()));
    } catch (err) {
      // Not being able to store them does not change what they say.
      this.log.error(
        { cptyOrg: input.ledger.cptyOrg, err },
        'storing the events read for a transfer failed',
      );
    }

    const event = answer.events.find(
      (e) => e.externalTransactionId === input.externalTransactionId,
    );
    return event
      ? { kind: 'FOUND', event, evidence: answer.evidence, fromDate }
      : { kind: 'ABSENT', evidence: answer.evidence, fromDate };
  }
}
