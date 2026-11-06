import { Inject, Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { DATABASE, type Database, type Queryable } from '../../common/db/db';
import { ConnectorRegistry, type ChannelConnector } from './channel-connector';

/** What the database says about channels. */
export interface CatalogRows {
  readonly channels: readonly { readonly code: string; readonly status: string }[];
  readonly rails: readonly { readonly code: string; readonly rail: string }[];
  readonly sources: readonly { readonly code: string; readonly source: string }[];
}

export async function readCatalog(db: Queryable): Promise<CatalogRows> {
  const [channels, rails, sources] = await Promise.all([
    db.selectFrom('stp.channel').select(['channel_code', 'status']).execute(),
    db.selectFrom('stp.channel_rail').select(['channel_code', 'rail']).execute(),
    db.selectFrom('stp.channel_source').select(['channel_code', 'source_address']).execute(),
  ]);
  return {
    channels: channels.map((r) => ({ code: r.channel_code, status: r.status })),
    rails: rails.map((r) => ({ code: r.channel_code, rail: r.rail })),
    sources: sources.map((r) => ({ code: r.channel_code, source: r.source_address })),
  };
}

/**
 * Where the code and the database disagree about channels, as sentences for a developer.
 *
 * A channel exists in two places: a connector in code and rows in `stp.channel`,
 * `stp.channel_rail` and `stp.channel_source`. Forget one side and nothing fails until the first
 * message arrives, so the two are compared when the API starts.
 */
export function findCatalogProblems(
  connectors: readonly Pick<ChannelConnector, 'channelCode' | 'sourceAddress' | 'rails'>[],
  db: CatalogRows,
): string[] {
  const problems: string[] = [];
  for (const c of connectors) {
    if (!db.channels.some((r) => r.code === c.channelCode)) {
      problems.push(`${c.channelCode}: connector registered but no stp.channel row (migration?)`);
      continue;
    }
    if (!db.sources.some((r) => r.code === c.channelCode && r.source === c.sourceAddress)) {
      problems.push(`${c.channelCode}: no stp.channel_source row for ${c.sourceAddress}`);
    }
    for (const rail of c.rails) {
      if (!db.rails.some((r) => r.code === c.channelCode && r.rail === rail)) {
        problems.push(`${c.channelCode}: no stp.channel_rail row for ${rail}`);
      }
    }
  }
  for (const r of db.channels) {
    if (r.status === 'ACTIVE' && !connectors.some((c) => c.channelCode === r.code)) {
      problems.push(`${r.code}: ACTIVE in stp.channel but no connector is registered`);
    }
  }
  return problems;
}

/**
 * Logs the disagreements when the API starts. Report only: it never stops the start, and a
 * database that is down is not this check's problem.
 */
@Injectable()
export class ChannelCatalogCheck implements OnApplicationBootstrap {
  private readonly log = new Logger(ChannelCatalogCheck.name);

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly registry: ConnectorRegistry,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    try {
      const problems = findCatalogProblems(this.registry.all(), await readCatalog(this.db));
      for (const p of problems) this.log.error(`channel set-up: ${p}`);
    } catch (err) {
      this.log.warn({ err }, 'channel set-up could not be checked');
    }
  }
}
