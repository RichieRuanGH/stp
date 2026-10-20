import { describe, expect, it } from 'vitest';
import { listCustomers } from './customers';
import { listDeposits, listWaitingConfirm } from './deposits';
import { NOT_IMPLEMENTED_EMPTY_PAGE } from './empty';
import { listWhitelist } from './whitelist';

describe('api boundary', () => {
  it('reports the lists that reach the API as wired', async () => {
    // `wired` is what lets a page tell "no rows" apart from "not connected yet". Deposits and
    // Waiting Confirm now reach `apps/api`, so they say so even when the answer is empty.
    for (const call of [
      () => listDeposits({ status: 'all', reason: null, search: '', channel: '', kind: '' }),
      () => listWaitingConfirm(),
    ]) {
      const page = await call();
      expect(page.rows).toEqual([]);
      expect(page.wired).toBe(true);
    }
  });

  it('reports customers and the whitelist as wired too, now that both reach the API', async () => {
    // They were the remaining inventory; both now reach `apps/api`. Grep
    // NOT_IMPLEMENTED_EMPTY_PAGE for what is left — the constant stays because the 17
    // placeholder pages still use it.
    for (const call of [
      () => listCustomers({ search: '', status: '' }),
      () => listWhitelist({ kind: 'BANK' }),
    ]) {
      const page = await call();
      expect(page.rows).toEqual([]);
      expect(page.wired).toBe(true);
    }
  });

  it('exposes one shared empty page, so the unwired inventory is greppable', () => {
    expect(NOT_IMPLEMENTED_EMPTY_PAGE).toEqual({ rows: [], total: 0, wired: false });
  });

  it('freezes the empty page so a caller cannot mutate the shared constant', () => {
    expect(Object.isFrozen(NOT_IMPLEMENTED_EMPTY_PAGE)).toBe(true);
    expect(Object.isFrozen(NOT_IMPLEMENTED_EMPTY_PAGE.rows)).toBe(true);
  });
});
