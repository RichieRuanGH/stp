import { describe, expect, it } from 'vitest';
import { NAV, NAV_ITEMS, navItemByRoute } from './nav';

describe('navigation inventory', () => {
  it('has the business groups, with deposits and withdrawals together as Transactions, plus Zai management', () => {
    expect(NAV.map((g) => g.id)).toEqual([
      'monitor',
      'txn',
      'fx',
      'cus',
      'apr',
      'chn',
      'zai',
      'rep',
      'risk',
      'adm',
    ]);
  });

  it('has 29 items: 18 built pages and 11 placeholders', () => {
    expect(NAV_ITEMS).toHaveLength(29);
    expect(NAV_ITEMS.filter((i) => i.inSprint)).toHaveLength(18);
    expect(NAV_ITEMS.filter((i) => !i.inSprint)).toHaveLength(11);
  });

  it('keeps Zai management admin-only: all four pages are built', () => {
    const zai = NAV.find((g) => g.id === 'zai');
    expect(zai?.items.map((i) => i.route)).toEqual([
      '/zai/config',
      '/zai/users',
      '/zai/accounts',
      '/zai/playground',
    ]);
    expect(zai?.items.every((i) => i.roles.join() === 'admin')).toBe(true);
    expect(zai?.items.filter((i) => i.inSprint).map((i) => i.id)).toEqual([
      'zai-config',
      'zai-users',
      'zai-accounts',
      'zai-playground',
    ]);
  });

  it('builds exactly the pages marked inSprint', () => {
    expect(
      NAV_ITEMS.filter((i) => i.inSprint)
        .map((i) => i.id)
        .sort(),
    ).toEqual([
      'approvals',
      'customers',
      'deposits',
      'history-events',
      'manual',
      'policy',
      'risk-settings',
      'roles',
      'rooroo',
      'users',
      'waiting',
      'wd-manual',
      'wd-tx',
      'whitelist',
      'zai-accounts',
      'zai-config',
      'zai-playground',
      'zai-users',
    ]);
  });

  it('groups the deposit and withdrawal pages under Transactions, in this order', () => {
    const txn = NAV.find((g) => g.id === 'txn');
    expect(txn?.title).toEqual({ en: 'Transactions', zh: '交易' });
    expect(txn?.items.map((i) => i.id)).toEqual([
      'manual',
      'deposits',
      'waiting',
      'wd-manual',
      'wd-tx',
    ]);
    expect(NAV.some((g) => g.id === 'dep' || g.id === 'wd')).toBe(false);
    expect(NAV_ITEMS.some((i) => i.id === 'wd-queue')).toBe(false);
  });

  it('keeps the routes the deposit pages always had', () => {
    expect(NAV_ITEMS.find((i) => i.id === 'manual')?.route).toBe('/deposits/manual');
    expect(NAV_ITEMS.find((i) => i.id === 'deposits')?.route).toBe('/deposits');
    expect(NAV_ITEMS.find((i) => i.id === 'waiting')?.route).toBe('/deposits/waiting');
    expect(NAV_ITEMS.find((i) => i.id === 'wd-manual')?.route).toBe('/withdrawals/manual');
  });

  it('gives every item a unique id and a unique route', () => {
    expect(new Set(NAV_ITEMS.map((i) => i.id)).size).toBe(NAV_ITEMS.length);
    expect(new Set(NAV_ITEMS.map((i) => i.route)).size).toBe(NAV_ITEMS.length);
  });

  it('gives every item a route starting with a single slash', () => {
    for (const i of NAV_ITEMS) {
      expect(i.route.startsWith('/')).toBe(true);
      expect(i.route.startsWith('//')).toBe(false);
    }
  });

  it('titles every item in both languages', () => {
    for (const i of NAV_ITEMS) {
      expect(i.title.en).not.toBe('');
      expect(i.title.zh).not.toBe('');
    }
  });

  it('gives every placeholder the purpose and parts copy PlaceholderPage renders', () => {
    for (const i of NAV_ITEMS.filter((x) => !x.inSprint)) {
      expect(i.purpose, `${i.id} needs a purpose`).not.toBeNull();
      expect(i.parts.length, `${i.id} needs parts`).toBeGreaterThan(0);
    }
  });

  it('gives every item at least one role, so nothing is unreachable', () => {
    for (const i of NAV_ITEMS) {
      expect(i.roles.length, `${i.id} has no roles`).toBeGreaterThan(0);
    }
  });

  it('restricts the administration group to admins', () => {
    const adm = NAV.find((g) => g.id === 'adm');
    expect(adm?.items.every((i) => i.roles.length === 1 && i.roles[0] === 'admin')).toBe(true);
  });

  it('places History Events after Whitelist in Customers', () => {
    const cus = NAV.find((g) => g.id === 'cus');
    expect(cus?.items.map((i) => i.id)).toEqual(['customers', 'whitelist', 'history-events']);
    expect(navItemByRoute('/customers/history-events')?.id).toBe('history-events');
  });

  it('looks an item up by route', () => {
    expect(navItemByRoute('/deposits/manual')?.id).toBe('manual');
    expect(navItemByRoute('/withdrawals')?.id).toBe('wd-tx');
    expect(navItemByRoute('/nope')).toBeUndefined();
  });
});
