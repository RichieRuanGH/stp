import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Ledger } from '@stp/rooroo-ex-client';
import type { Database } from '../../common/db/db';
import { DATABASE } from '../../common/db/db';
import { withTx } from '../../common/db/with-tx';
import { AccountEventsService, utcDate } from '../account-events/account-events.service';
import { LedgerBalanceService } from '../stp/ledger-balance.service';
import {
  countUnattemptedLedgers,
  ledgerKey,
  listBackfilledLedgers,
  listSyncTargets,
  readSyncState,
  recordBackfill,
  recordSyncRun,
  upsertEvents,
  type SyncTrigger,
} from './history-event.repository';

/** A page open syncs only when the last successful run is older than this. */
export const STALE_AFTER_MS = 60 * 60 * 1000;
/** After a failed run a page open does not try again for this long (the Update button always does). */
export const RETRY_AFTER_FAILURE_MS = 5 * 60 * 1000;

/**
 * A run succeeded unless every account's call failed. A run with no accounts at all has nothing to
 * fail, so it counts as a success: there is nothing to retry.
 */
export function syncSucceeded(ledgers: number, failures: number): boolean {
  return ledgers === 0 || failures < ledgers;
}

/** What one sync run did. */
export interface HistorySyncSummary {
  /** Accounts asked about, one call each. */
  readonly ledgers: number;
  /** Events Integral reported, new or already stored. */
  readonly events: number;
  /** Events stored for the first time. */
  readonly inserted: number;
  /** Accounts whose whole history was read for the first time in this run. */
  readonly backfilled: number;
  /** Accounts whose call or write failed, and why. The rest were synced regardless. */
  readonly failures: readonly {
    readonly cptyOrg: string;
    readonly cptyAccount: string;
    readonly reason: string;
  }[];
  /** The balance refresh of the accounts that got new events. */
  readonly balanceRefresh: { readonly ledgers: number; readonly failures: number };
}

export interface RefreshIfStaleResult {
  readonly refreshed: boolean;
  /** When the last successful sync finished; null if none has. */
  readonly lastRefreshedAt: Date | null;
  readonly summary?: HistorySyncSummary;
}

/**
 * Keeps `stp.history_event` in step with Integral.
 *
 * A run asks Integral for every customer account's events from a date on (one call per account, all
 * currencies) — except an account that has never had its history read, which is asked for
 * EVERYTHING, once (`stp.history_event_backfill` says which have). It stores them, and — for the accounts that got events not seen before — refreshes that
 * account's balances once, because a new deposit or withdrawal means the balance moved. Event
 * balances are never used for that: they are from the broker's side. Every run is recorded in
 * `stp.history_event_sync_state`, which is what the 60-minute rule of the page reads.
 *
 * One run at a time. A caller that arrives while one is running shares it, unless it asks for more
 * than the running one covers — an earlier start date, or a full read of every account when the
 * running one is not — in which case it gets its own run afterwards.
 */
@Injectable()
export class HistoryEventSyncService {
  private readonly log = new Logger(HistoryEventSyncService.name);
  private running: {
    readonly fromDate: string;
    readonly full: boolean;
    readonly promise: Promise<HistorySyncSummary>;
  } | null = null;

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly events: AccountEventsService,
    private readonly balances: LedgerBalanceService,
  ) {}

  /** The time source; a test replaces it. */
  clock: () => Date = () => new Date();

  /**
   * Syncs every account's events from `fromDate` (`yyyy-MM-dd`, UTC) on. With `full`, every account
   * is read from the very beginning instead, whether or not it has its history already: the
   * console's "full update". An account that has never been read is always read in full.
   */
  refreshFrom(
    fromDate: string,
    trigger: SyncTrigger,
    options: { readonly full?: boolean } = {},
  ): Promise<HistorySyncSummary> {
    const full = options.full === true;
    const current = this.running;
    if (current && current.fromDate <= fromDate && (current.full || !full)) return current.promise;
    // Nothing running, or the running one covers less than this caller needs: wait, then run.
    const promise = (current ? current.promise.catch(() => undefined) : Promise.resolve()).then(
      () => this.run(fromDate, trigger, full),
    );
    const entry = { fromDate, full, promise };
    this.running = entry;
    void promise.then(
      () => this.release(entry),
      () => this.release(entry),
    );
    return promise;
  }

  /**
   * The page-open path: syncs from today when the last successful run is older than
   * `STALE_AFTER_MS` (or none has run), or when an account has never had its history read; and only
   * if the last attempt, when it failed, is older than `RETRY_AFTER_FAILURE_MS`. An account whose
   * full read was tried and failed does not count as waiting.
   */
  async refreshIfStale(now: Date = this.clock()): Promise<RefreshIfStaleResult> {
    const state = await readSyncState(this.db);
    const successStale =
      !state?.lastSuccessAt ||
      now.getTime() - state.lastSuccessAt.getTime() > STALE_AFTER_MS ||
      (await countUnattemptedLedgers(this.db)) > 0;
    const retryAllowed =
      !state || now.getTime() - state.lastAttemptAt.getTime() > RETRY_AFTER_FAILURE_MS;
    if (!(successStale && retryAllowed)) {
      return { refreshed: false, lastRefreshedAt: state?.lastSuccessAt ?? null };
    }
    const summary = await this.refreshFrom(utcDate(now), 'PAGE_OPEN');
    const after = await readSyncState(this.db);
    return { refreshed: true, lastRefreshedAt: after?.lastSuccessAt ?? null, summary };
  }

  private release(entry: { fromDate: string; full: boolean }): void {
    if (this.running === entry) this.running = null;
  }

  private async run(
    fromDate: string,
    trigger: SyncTrigger,
    forceFull: boolean,
  ): Promise<HistorySyncSummary> {
    const targets = await listSyncTargets(this.db);
    const backfilledBefore = await listBackfilledLedgers(this.db);
    let events = 0;
    let inserted = 0;
    let backfilled = 0;
    const failures: { cptyOrg: string; cptyAccount: string; reason: string }[] = [];
    const changed: Ledger[] = [];

    for (const ledger of targets) {
      // An account that has not had its history read is asked for all of it, once; the rest from
      // `fromDate` on, unless a full update was asked for. One account failing never stops the next.
      const full = forceFull || !backfilledBefore.has(ledgerKey(ledger));
      const answer = await this.events.fetch(full ? { ledger } : { ledger, fromDate });
      if (!answer.ok) {
        this.log.warn(
          `events read failed for ${ledger.cptyOrg}/${ledger.cptyAccount}: ${answer.reason}`,
        );
        failures.push({
          cptyOrg: ledger.cptyOrg,
          cptyAccount: ledger.cptyAccount,
          reason: answer.reason,
        });
        if (full) await this.noteBackfillFailed(ledger, answer.reason);
        continue;
      }
      try {
        // The events and the note that the history is in are written together: an account is
        // marked only if every one of its events was stored.
        const stored = await withTx(this.db, async (tx) => {
          const result = await upsertEvents(tx, ledger, answer.events, this.clock());
          if (full) {
            await recordBackfill(tx, ledger, { at: this.clock(), events: answer.events.length });
          }
          return result;
        });
        events += answer.events.length;
        inserted += stored.inserted;
        if (full) backfilled += 1;
        if (stored.inserted > 0) changed.push(ledger);
      } catch (err) {
        this.log.error({ cptyOrg: ledger.cptyOrg, err }, 'storing events failed');
        failures.push({
          cptyOrg: ledger.cptyOrg,
          cptyAccount: ledger.cptyAccount,
          reason: 'the events could not be stored',
        });
        if (full) await this.noteBackfillFailed(ledger, 'the events could not be stored');
      }
    }

    const balanceRefresh = await this.refreshBalances(changed);
    const summary: HistorySyncSummary = {
      ledgers: targets.length,
      events,
      inserted,
      backfilled,
      failures,
      balanceRefresh,
    };

    // Recorded even when the run failed: the page's retry throttle reads the attempt time.
    try {
      await withTx(this.db, (tx) =>
        recordSyncRun(tx, {
          at: this.clock(),
          trigger,
          fromDate,
          ledgers: targets.length,
          events,
          inserted,
          failures: failures.length,
          error: failures[0]?.reason ?? null,
          success: syncSucceeded(targets.length, failures.length),
        }),
      );
    } catch (err) {
      this.log.error({ err }, 'recording the sync run failed');
    }
    return summary;
  }

  /** Never throws: a failed note must not hide the failure it describes. */
  private async noteBackfillFailed(ledger: Ledger, reason: string): Promise<void> {
    try {
      await withTx(this.db, (tx) =>
        recordBackfill(tx, ledger, { at: this.clock(), error: reason }),
      );
    } catch (err) {
      this.log.error({ cptyOrg: ledger.cptyOrg, err }, 'recording a failed full read failed');
    }
  }

  /** Never throws: a balance that could not be refreshed must not fail the sync that found the events. */
  private async refreshBalances(
    changed: readonly Ledger[],
  ): Promise<{ ledgers: number; failures: number }> {
    if (changed.length === 0) return { ledgers: 0, failures: 0 };
    try {
      const summary = await this.balances.refreshFor(changed);
      return { ledgers: changed.length, failures: summary.failures.length };
    } catch (err) {
      this.log.error({ err }, 'refreshing balances after new events failed');
      return { ledgers: changed.length, failures: changed.length };
    }
  }
}
