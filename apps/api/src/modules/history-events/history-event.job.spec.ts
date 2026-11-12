import type { AppConfig } from '../../config/app-config';
import { HistoryEventJob } from './history-event.job';
import type { HistoryEventSyncService, HistorySyncSummary } from './history-event-sync.service';

const SUMMARY: HistorySyncSummary = {
  ledgers: 1,
  events: 0,
  inserted: 0,
  backfilled: 0,
  failures: [],
  balanceRefresh: { ledgers: 0, failures: 0 },
};

function jobWith(refreshFrom: jest.Mock, enabled = true): HistoryEventJob {
  return new HistoryEventJob(
    { refreshFrom } as unknown as HistoryEventSyncService,
    { matchEngineEnabled: enabled } as AppConfig,
  );
}

describe('HistoryEventJob', () => {
  afterEach(() => jest.useRealTimers());

  it('reads from three days ago (UTC) with the NIGHTLY trigger', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-11-12T03:00:00Z'));
    const refreshFrom = jest.fn().mockResolvedValue(SUMMARY);
    await jobWith(refreshFrom).run();
    expect(refreshFrom).toHaveBeenCalledWith('2026-11-09', 'NIGHTLY');
  });

  it('does nothing when the match engine is disabled', async () => {
    const refreshFrom = jest.fn();
    await jobWith(refreshFrom, false).run();
    expect(refreshFrom).not.toHaveBeenCalled();
  });

  it('swallows a failure', async () => {
    const refreshFrom = jest.fn().mockRejectedValue(new Error('boom'));
    await expect(jobWith(refreshFrom).run()).resolves.toBeUndefined();
  });

  it('skips a run while the previous one is still going', async () => {
    let release: (s: HistorySyncSummary) => void = () => undefined;
    const refreshFrom = jest
      .fn()
      .mockReturnValue(new Promise<HistorySyncSummary>((r) => (release = r)));
    const job = jobWith(refreshFrom);
    const first = job.run();
    await job.run();
    expect(refreshFrom).toHaveBeenCalledTimes(1);
    release(SUMMARY);
    await first;
  });
});
