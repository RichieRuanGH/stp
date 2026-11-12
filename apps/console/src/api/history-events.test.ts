import { describe, expect, it } from 'vitest';
import { historyEventsPath } from './history-events';

describe('historyEventsPath', () => {
  it('opens the page on one account and currency, matched exactly', () => {
    const url = new URL(
      `http://x${historyEventsPath({ provider: 'INTDIGI11', cptyOrg: 'ROOROO', cptyLe: 'ROOROO', currency: 'ETH' })}`,
    );
    expect(url.pathname).toBe('/customers/history-events');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      provider: 'INTDIGI11',
      cptyOrg: 'ROOROO',
      cptyLe: 'ROOROO',
      currency: 'ETH',
      exact: 'true',
    });
  });

  it('leaves the provider out when the customer has none, and encodes odd names', () => {
    const url = new URL(
      `http://x${historyEventsPath({ provider: null, cptyOrg: 'A&B', cptyLe: 'x y/z', currency: 'USD' })}`,
    );
    expect(url.searchParams.has('provider')).toBe(false);
    expect(url.searchParams.get('cptyOrg')).toBe('A&B');
    expect(url.searchParams.get('cptyLe')).toBe('x y/z');
  });
});
