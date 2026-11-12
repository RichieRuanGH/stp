import { formatIsoInZone } from './history-event-time';

describe('formatIsoInZone', () => {
  it('writes UTC with a Z and no milliseconds', () => {
    expect(formatIsoInZone(new Date('2026-07-20T05:51:53.123Z'), 'UTC')).toBe(
      '2026-07-20T05:51:53Z',
    );
  });

  it('writes Sydney winter time (AEST, +10:00)', () => {
    expect(formatIsoInZone(new Date('2026-07-20T05:51:53Z'), 'Australia/Sydney')).toBe(
      '2026-07-20T15:51:53+10:00',
    );
  });

  it('writes Sydney summer time (AEDT, +11:00)', () => {
    expect(formatIsoInZone(new Date('2026-12-01T00:00:00Z'), 'Australia/Sydney')).toBe(
      '2026-12-01T11:00:00+11:00',
    );
  });

  it('writes midnight as 00, not 24', () => {
    expect(formatIsoInZone(new Date('2026-11-11T13:00:00Z'), 'Australia/Sydney')).toBe(
      '2026-11-12T00:00:00+11:00',
    );
  });
});
