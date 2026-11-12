import type { AccountEventsQuery, AccountEventsResult, RooRooExClient } from '@stp/rooroo-ex-client';
import { AccountEventsService, utcDate } from './account-events.service';

const QUERY: AccountEventsQuery = {
  ledger: { provider: 'P', cptyOrg: 'ORG', cptyAccount: 'LE' },
  fromDate: '2026-11-12',
};

function serviceWith(accountEvents: RooRooExClient['accountEvents']): AccountEventsService {
  return new AccountEventsService({ accountEvents } as unknown as RooRooExClient);
}

describe('AccountEventsService', () => {
  it('passes the query to the client unchanged and returns its answer', async () => {
    const answer: AccountEventsResult = { ok: false, reason: 'nope' };
    const seen: AccountEventsQuery[] = [];
    const service = serviceWith(async (q) => {
      seen.push(q);
      return answer;
    });
    await expect(service.fetch(QUERY)).resolves.toBe(answer);
    expect(seen).toEqual([QUERY]);
  });

  it('turns a thrown client error into ok:false', async () => {
    const service = serviceWith(async () => {
      throw new Error('boom');
    });
    const result = await service.fetch(QUERY);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain('boom');
  });
});

describe('utcDate', () => {
  it('is the UTC calendar date', () => {
    expect(utcDate(new Date('2026-11-12T23:59:59Z'))).toBe('2026-11-12');
  });

  it('goes back whole days', () => {
    expect(utcDate(new Date('2026-11-12T00:30:00Z'), 3)).toBe('2026-11-09');
  });
});
