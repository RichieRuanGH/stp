import { describe, expect, it } from 'vitest';
import {
  DEPOSIT_STATUSES,
  REASON_LABEL,
  STATUS_CLASS,
  STATUS_LABEL,
  WAITING_CONFIRM_REASONS,
} from './status';

describe('deposit statuses', () => {
  it('has exactly the five states of the design status machine', () => {
    expect([...DEPOSIT_STATUSES]).toEqual([
      'NEW',
      'PROCESSING',
      'WAITING_CONFIRM',
      'DONE',
      'FAILED',
    ]);
  });

  it('labels every status in both languages', () => {
    for (const s of DEPOSIT_STATUSES) {
      expect(STATUS_LABEL[s].en).not.toBe('');
      expect(STATUS_LABEL[s].zh).not.toBe('');
    }
  });

  it('maps every status to a prototype token class', () => {
    expect(STATUS_CLASS).toEqual({
      NEW: 's-new',
      PROCESSING: 's-proc',
      WAITING_CONFIRM: 's-wait',
      DONE: 's-done',
      FAILED: 's-fail',
    });
  });
});

describe('waiting confirm reasons', () => {
  it('has exactly the seven reasons: five for the customer and RooRoo, two for the risk review', () => {
    expect([...WAITING_CONFIRM_REASONS]).toEqual([
      'NO_CUSTOMER_MATCH',
      'MULTIPLE_CUSTOMERS',
      'CUSTOMER_SUSPENDED',
      'ROOROO_DEPOSIT_FAILED',
      'RISK_REJECTED',
      'RISK_TIMEOUT',
      'OTHER',
    ]);
  });

  it('carries the prototype Chinese labels verbatim', () => {
    expect(REASON_LABEL.NO_CUSTOMER_MATCH.zh).toBe('客户未匹配');
    expect(REASON_LABEL.MULTIPLE_CUSTOMERS.zh).toBe('匹配到多个客户');
    expect(REASON_LABEL.CUSTOMER_SUSPENDED.zh).toBe('客户已暂停或关闭');
    expect(REASON_LABEL.ROOROO_DEPOSIT_FAILED.zh).toBe('RooRoo 入账失败');
    expect(REASON_LABEL.OTHER.zh).toBe('其他');
  });
});
