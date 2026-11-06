import { describe, expect, it } from 'vitest';
import {
  RESERVING_STATUSES,
  WITHDRAWAL_STATUSES,
  WITHDRAWAL_STATUS_CLASS,
  WITHDRAWAL_STATUS_LABEL,
  isWithdrawalStatus,
} from './withdrawal';

describe('withdrawal statuses', () => {
  it('reserves exactly the statuses whose money is not yet settled', () => {
    expect([...RESERVING_STATUSES]).toEqual(['PENDING', 'PROCESSING', 'NEEDS_REVIEW']);
  });

  it('labels and styles every status in both languages', () => {
    for (const s of WITHDRAWAL_STATUSES) {
      expect(WITHDRAWAL_STATUS_LABEL[s].en).not.toBe('');
      expect(WITHDRAWAL_STATUS_LABEL[s].zh).not.toBe('');
      expect(WITHDRAWAL_STATUS_CLASS[s]).toMatch(/^s-/);
    }
  });

  it('recognises only the five statuses', () => {
    expect(isWithdrawalStatus('NEEDS_REVIEW')).toBe(true);
    expect(isWithdrawalStatus('WAITING_CONFIRM')).toBe(false);
  });
});
