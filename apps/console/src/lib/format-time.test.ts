import { describe, expect, it } from 'vitest';
import { formatTime } from './format-time';

describe('formatTime', () => {
  it('writes UTC with its name', () => {
    expect(formatTime('2026-07-20T05:51:53Z', 'UTC')).toBe('2026-07-20 05:51:53 UTC');
  });

  it('writes Sydney winter time (AEST)', () => {
    expect(formatTime('2026-07-20T05:51:53Z', 'Australia/Sydney')).toBe('2026-07-20 15:51:53 AEST');
  });

  it('writes Sydney summer time (AEDT)', () => {
    expect(formatTime('2026-12-01T00:00:00Z', 'Australia/Sydney')).toBe('2026-12-01 11:00:00 AEDT');
  });

  it('writes midnight as 00, not 24', () => {
    expect(formatTime('2026-11-11T13:00:00Z', 'Australia/Sydney')).toBe('2026-11-12 00:00:00 AEDT');
  });

  it('returns what it was given when it is not a time', () => {
    expect(formatTime('not a time', 'UTC')).toBe('not a time');
  });
});
