import { describe, expect, it } from 'vitest';
import { NAV, NAV_ITEMS, navItemByRoute } from './nav';

describe('navigation inventory', () => {
  it('has the ten business groups from the prototype', () => {
    expect(NAV.map((g) => g.id)).toEqual([
      'monitor',
      'dep',
      'wd',
      'fx',
      'cus',
      'apr',
      'chn',
      'rep',
      'risk',
      'adm',
    ]);
  });

  it('has 23 items: 6 built this sprint and 17 placeholders', () => {
    expect(NAV_ITEMS).toHaveLength(23);
    expect(NAV_ITEMS.filter((i) => i.inSprint)).toHaveLength(6);
    expect(NAV_ITEMS.filter((i) => !i.inSprint)).toHaveLength(17);
  });

  it('builds the pages CLAUDE.md section 12 lists, and the RooRooEx connection page', () => {
    expect(
      NAV_ITEMS.filter((i) => i.inSprint)
        .map((i) => i.id)
        .sort(),
    ).toEqual(['customers', 'deposits', 'manual', 'rooroo', 'waiting', 'whitelist']);
  });

  it('keeps withdrawals in the rail as reserved, per decisions.md section 8', () => {
    const wd = NAV.find((g) => g.id === 'wd');
    expect(wd?.title.zh).toBe('出金');
    expect(wd?.items.map((i) => i.id)).toEqual(['wd-tx', 'wd-queue']);
    expect(wd?.items.every((i) => i.scope === 'res' && !i.inSprint)).toBe(true);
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

  it('looks an item up by route', () => {
    expect(navItemByRoute('/deposits/manual')?.id).toBe('manual');
    expect(navItemByRoute('/withdrawals')?.id).toBe('wd-tx');
    expect(navItemByRoute('/nope')).toBeUndefined();
  });
});
