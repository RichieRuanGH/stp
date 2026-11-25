import type { Database } from '../../common/db/db';
import type { AppConfig } from '../../config/app-config';
import type { CompletionReportService } from './completion-report.service';
import type { RiskDecisionApplier } from './risk-decision.applier';
import { RiskInboxJob } from './risk-inbox.job';

/**
 * A database that cannot even start a transaction: a dropped connection, a restart. The job must
 * give up for this run and try again at the next tick, not retry at once in a loop that never
 * ends (which would also starve the process of everything else).
 *
 * The fake recovers after 100 attempts only so that a job that does spin finishes this test and
 * fails it, instead of hanging the runner.
 */
function unreachableDatabase() {
  const state = { attempts: 0 };
  const db = {
    isTransaction: false,
    transaction: () => {
      state.attempts += 1;
      if (state.attempts <= 100) throw new Error('connection refused');
      return { setIsolationLevel: () => ({ execute: async () => false }) };
    },
  } as unknown as Database;
  return { db, state };
}

describe('RiskInboxJob when the database is unreachable', () => {
  it('tries once for decisions and once for confirmations, then ends the run', async () => {
    const { db, state } = unreachableDatabase();
    const job = new RiskInboxJob(
      db,
      {} as RiskDecisionApplier,
      { riskJobsEnabled: true } as AppConfig,
      undefined,
      {} as CompletionReportService,
    );
    const summary = await job.runOnce();
    expect(state.attempts).toBe(2);
    expect(summary).toEqual({ processed: 0, failed: 2 });
  });
});
