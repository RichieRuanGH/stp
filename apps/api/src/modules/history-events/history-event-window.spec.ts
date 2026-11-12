import {
  RETRY_AFTER_FAILURE_MS,
  STALE_AFTER_MS,
  syncSucceeded,
} from './history-event-sync.service';

describe('sync timing', () => {
  it('goes stale after 60 minutes', () => {
    expect(STALE_AFTER_MS).toBe(3_600_000);
  });

  it('does not retry a failed page-open sync for 5 minutes', () => {
    expect(RETRY_AFTER_FAILURE_MS).toBe(300_000);
  });
});

describe('syncSucceeded', () => {
  it('counts a run with no accounts as a success', () => {
    expect(syncSucceeded(0, 0)).toBe(true);
  });

  it('is a success while at least one account worked', () => {
    expect(syncSucceeded(3, 2)).toBe(true);
  });

  it('is a failure only when every account failed', () => {
    expect(syncSucceeded(3, 3)).toBe(false);
    expect(syncSucceeded(1, 1)).toBe(false);
  });
});
