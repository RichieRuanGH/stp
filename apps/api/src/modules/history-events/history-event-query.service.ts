import { Inject, Injectable } from '@nestjs/common';
import type { Database } from '../../common/db/db';
import { DATABASE } from '../../common/db/db';
import { ApiError } from '../../common/db/pg-errors';
import {
  countEvents,
  distinctCurrencies,
  listEvents,
  readSyncState,
  type HistoryEventFilter,
  type HistoryEventRow,
} from './history-event.repository';
import type { ExportHistoryEventsQuery } from './history-event-query.dto';

/** The most currencies one filter may name. */
const MAX_CURRENCIES = 50;

/** The most rows one export will write. */
export const EXPORT_MAX_ROWS = 50_000;

/** A real calendar day written `yyyy-MM-dd` (the DTO checked the shape; `2026-02-31` has it too). */
function isCalendarDay(day: string): boolean {
  const d = new Date(`${day}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === day;
}

/** Reads the stored events for the console: the list, its count, the currencies, the export. */
@Injectable()
export class HistoryEventQueryService {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  /** The filter, checked: a bad day or a `toDate` before the `fromDate` is a 400. */
  filterOf(query: ExportHistoryEventsQuery): HistoryEventFilter {
    for (const [name, day] of [
      ['fromDate', query.fromDate],
      ['toDate', query.toDate],
    ] as const) {
      if (day !== undefined && !isCalendarDay(day)) {
        throw new ApiError(400, 'VALIDATION_FAILED', `${name} is not a calendar day (yyyy-MM-dd)`);
      }
    }
    if (query.fromDate && query.toDate && query.toDate < query.fromDate) {
      throw new ApiError(400, 'VALIDATION_FAILED', 'toDate is before fromDate');
    }
    const currencies = [
      ...new Set(
        (query.currency ?? '')
          .split(',')
          .map((c) => c.trim())
          .filter((c) => c !== ''),
      ),
    ];
    if (currencies.length > MAX_CURRENCIES) {
      throw new ApiError(400, 'VALIDATION_FAILED', `at most ${MAX_CURRENCIES} currencies at once`);
    }
    return {
      ...(query.cptyOrg ? { cptyOrg: query.cptyOrg } : {}),
      ...(query.cptyLe ? { cptyLe: query.cptyLe } : {}),
      ...(query.externalTransactionId
        ? { externalTransactionId: query.externalTransactionId }
        : {}),
      ...(query.provider ? { provider: query.provider } : {}),
      ...(query.exact ? { exact: true } : {}),
      ...(currencies.length > 0 ? { currencies } : {}),
      ...(query.fromDate ? { fromDate: query.fromDate } : {}),
      ...(query.toDate ? { toDate: query.toDate } : {}),
      tz: query.tz ?? 'UTC',
    };
  }

  async list(filter: HistoryEventFilter, page: { limit: number; offset: number }) {
    const [rows, total, state] = await Promise.all([
      listEvents(this.db, filter, page),
      countEvents(this.db, filter),
      readSyncState(this.db),
    ]);
    return { rows, total, lastRefreshedAt: state?.lastSuccessAt ?? null };
  }

  currencies(): Promise<string[]> {
    return distinctCurrencies(this.db);
  }

  /** Every row of the filter, or a 422 when there are more than `EXPORT_MAX_ROWS`. */
  async exportRows(filter: HistoryEventFilter): Promise<readonly HistoryEventRow[]> {
    const rows = await listEvents(this.db, filter, { limit: EXPORT_MAX_ROWS + 1, offset: 0 });
    if (rows.length > EXPORT_MAX_ROWS) {
      throw new ApiError(
        422,
        'EXPORT_TOO_LARGE',
        `More than ${EXPORT_MAX_ROWS} events match: narrow the filters and export again`,
      );
    }
    return rows;
  }
}
