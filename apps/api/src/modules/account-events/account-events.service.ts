import { Inject, Injectable, Logger } from '@nestjs/common';
import type {
  AccountEventsQuery,
  AccountEventsResult,
  RooRooExClient,
} from '@stp/rooroo-ex-client';
import { ROOROO_EX_CLIENT } from '../rooroo-ex/rooroo-ex.token';

/**
 * The one place the API asks Integral for deposit and withdrawal events (`accountEvents`).
 *
 * Whatever needs them — the history sync, the check of a transfer whose answer was lost, anything
 * later — injects this and nothing else; none of them talks to the RooRooEx client for events
 * directly. The call itself (paging, decimal-safe parsing, the session) is in
 * `@stp/rooroo-ex-client`; this is its Nest entry point, so a policy that must apply to every
 * caller (a rate limit, a log line, a cache) has a single place to live.
 *
 * Read-only towards Integral. Never throws: a failure is `{ ok: false, reason }`.
 */
@Injectable()
export class AccountEventsService {
  private readonly log = new Logger(AccountEventsService.name);

  constructor(@Inject(ROOROO_EX_CLIENT) private readonly client: RooRooExClient) {}

  async fetch(query: AccountEventsQuery): Promise<AccountEventsResult> {
    try {
      return await this.client.accountEvents(query);
    } catch (err) {
      // The client is contracted never to throw; if it does, this is still a failed read.
      this.log.error({ cptyOrg: query.ledger.cptyOrg, err }, 'accountEvents threw');
      return { ok: false, reason: `the events call failed: ${describe(err)}` };
    }
  }
}

/**
 * A UTC calendar date (`yyyy-MM-dd`), the format `accountEvents` takes, `minusDays` days before `d`.
 * Integral's `createdDate` is UTC, so every date the events code builds is a UTC date.
 */
export function utcDate(d: Date, minusDays = 0): string {
  return new Date(d.getTime() - minusDays * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

function describe(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
