import { Body, Controller, Get, Header, HttpCode, Post, Query, Res } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiProduces, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { ApiError } from '../../common/db/pg-errors';
import { ApiErrors, SIGNED_IN_ERRORS, VALIDATION_ERROR } from '../../common/http/api-docs';
import { RequirePermission } from '../auth/permissions.guard';
import { buildCsv } from './history-event-csv';
import {
  ExportHistoryEventsQuery,
  ListHistoryEventsQuery,
  RefreshHistoryEventsBody,
} from './history-event-query.dto';
import { HistoryEventQueryService } from './history-event-query.service';
import {
  HistoryCurrenciesResponse,
  HistoryEventListResponse,
  HistoryRefreshIfStaleResponse,
  HistoryRefreshResponse,
  toHistoryEventResponse,
  toSummaryResponse,
} from './history-event-response';
import { HistoryEventSyncService } from './history-event-sync.service';
import { utcDate } from '../account-events/account-events.service';

/**
 * The deposit and withdrawal events Integral holds for our customers' accounts, as stored here.
 *
 * Every route needs `CUSTOMER_VIEW`, which every role holds: the page is a read-only view of what
 * Integral reports. Refreshing asks Integral (read-only) and writes only this table and the
 * balances of accounts that got new events.
 */
@ApiTags('History events')
@Controller('api/v1/history-events')
export class HistoryEventsController {
  constructor(
    private readonly query: HistoryEventQueryService,
    private readonly sync: HistoryEventSyncService,
  ) {}

  @Get()
  @RequirePermission('CUSTOMER_VIEW')
  @ApiOperation({
    operationId: 'listHistoryEvents',
    summary: 'List the stored history events',
    description:
      'Requires `CUSTOMER_VIEW`. Newest first, read from the local table, never from Integral. ' +
      '`cptyOrg` and `cptyLe` match as "contains", ignoring case; `currency` exactly; ' +
      '`fromDate` and `toDate` are inclusive days in `tz` (`UTC` or `Australia/Sydney`, default `UTC`). ' +
      'Times in the answer are UTC instants.',
  })
  @ApiOkResponse({ type: HistoryEventListResponse })
  @ApiErrors({ ...VALIDATION_ERROR, ...SIGNED_IN_ERRORS })
  async list(@Query() q: ListHistoryEventsQuery): Promise<HistoryEventListResponse> {
    const filter = this.query.filterOf(q);
    const { rows, total, lastRefreshedAt } = await this.query.list(filter, {
      limit: q.limit ?? 50,
      offset: q.offset ?? 0,
    });
    return {
      events: rows.map(toHistoryEventResponse),
      total,
      lastRefreshedAt: lastRefreshedAt?.toISOString() ?? null,
    };
  }

  @Get('currencies')
  @RequirePermission('CUSTOMER_VIEW')
  @ApiOperation({
    operationId: 'listHistoryEventCurrencies',
    summary: 'The currencies present in the stored events',
    description: "Requires `CUSTOMER_VIEW`. Distinct and sorted; for the page's currency filter.",
  })
  @ApiOkResponse({ type: HistoryCurrenciesResponse })
  @ApiErrors({ ...SIGNED_IN_ERRORS })
  async currencies(): Promise<HistoryCurrenciesResponse> {
    return { currencies: await this.query.currencies() };
  }

  @Get('export')
  @RequirePermission('CUSTOMER_VIEW')
  @Header('Cache-Control', 'no-store')
  @ApiProduces('text/csv')
  @ApiOperation({
    operationId: 'exportHistoryEvents',
    summary: 'Export the stored history events as CSV',
    description:
      'Requires `CUSTOMER_VIEW`. The same filters as the list, no paging; times are written in `tz` ' +
      'with their offset and the header names the zone. Text that a spreadsheet would read as a ' +
      'formula is prefixed with an apostrophe. At most 50 000 rows (`422 EXPORT_TOO_LARGE`).',
  })
  @ApiOkResponse({ description: 'The CSV file.', schema: { type: 'string' } })
  @ApiErrors({
    ...VALIDATION_ERROR,
    ...SIGNED_IN_ERRORS,
    422: '`EXPORT_TOO_LARGE`: more than 50 000 events match.',
  })
  async export(
    @Query() q: ExportHistoryEventsQuery,
    @Res({ passthrough: true }) res: Response,
  ): Promise<string> {
    const filter = this.query.filterOf(q);
    const rows = await this.query.exportRows(filter);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="history-events-${utcDate(new Date())}.csv"`,
    );
    return buildCsv(rows, filter.tz);
  }

  @Post('refresh')
  @HttpCode(200)
  @RequirePermission('CUSTOMER_VIEW')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'refreshHistoryEvents',
    summary: 'Read events from Integral now',
    description:
      'Requires `CUSTOMER_VIEW`. Asks Integral (`accountEvents`, read-only) for every customer ' +
      "account's events from today (UTC) on, one call per account, and stores the new ones; an " +
      'account never read before is read from the very beginning. With `{ "full": true }` every ' +
      'account is read from the very beginning (a "full update", which can take a while). For the ' +
      'accounts that got new events it then refreshes their balances once. An account whose call ' +
      'fails is listed under `failures` and the others are still synced; only when every call ' +
      'fails is the answer `502 HISTORY_REFRESH_FAILED`. Always runs, whatever the last sync was.',
  })
  @ApiOkResponse({ type: HistoryRefreshResponse })
  @ApiErrors({
    ...SIGNED_IN_ERRORS,
    502: '`HISTORY_REFRESH_FAILED`: no usable RooRooEx connection, or every call to Integral failed.',
  })
  async refresh(@Body() body: RefreshHistoryEventsBody): Promise<HistoryRefreshResponse> {
    const summary = await this.sync.refreshFrom(utcDate(new Date()), 'UPDATE_BUTTON', {
      full: body?.full === true,
    });
    const first = summary.failures[0];
    if (first && summary.failures.length === summary.ledgers) {
      throw new ApiError(
        502,
        'HISTORY_REFRESH_FAILED',
        `Events could not be read from RooRooEx: ${first.reason}`,
      );
    }
    return { refreshed: true, summary: toSummaryResponse(summary) };
  }

  @Post('refresh-if-stale')
  @HttpCode(200)
  @RequirePermission('CUSTOMER_VIEW')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'refreshHistoryEventsIfStale',
    summary: "Read today's events from Integral only if the last sync is old",
    description:
      'Requires `CUSTOMER_VIEW`. What the page calls when it opens: does what `refresh` does when ' +
      'the last successful sync is more than 60 minutes old (or none has run), and otherwise ' +
      'nothing. After a failed sync it waits 5 minutes before trying again. Never an error for ' +
      'a failed read: `refreshed` is true and the failures are in `summary`.',
  })
  @ApiOkResponse({ type: HistoryRefreshIfStaleResponse })
  @ApiErrors({ ...SIGNED_IN_ERRORS })
  async refreshIfStale(): Promise<HistoryRefreshIfStaleResponse> {
    const r = await this.sync.refreshIfStale();
    return {
      refreshed: r.refreshed,
      lastRefreshedAt: r.lastRefreshedAt?.toISOString() ?? null,
      ...(r.summary ? { summary: toSummaryResponse(r.summary) } : {}),
    };
  }
}
