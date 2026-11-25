import { b, type Bilingual } from './i18n/types';

/**
 * The deposit status machine, from `CLAUDE.md`:
 *   NEW -> PROCESSING -> WAITING_CONFIRM | DONE | FAILED
 *   WAITING_CONFIRM -> PROCESSING (retry / re-match) | FAILED
 * Order here is pipeline order, which is the order the stage strip renders.
 */
export type DepositStatus = 'NEW' | 'PROCESSING' | 'WAITING_CONFIRM' | 'DONE' | 'FAILED';

export const DEPOSIT_STATUSES = [
  'NEW',
  'PROCESSING',
  'WAITING_CONFIRM',
  'DONE',
  'FAILED',
] as const satisfies readonly DepositStatus[];

/** Ported from the prototype's `ST` map (console-prototype.html:576). */
export const STATUS_LABEL: Record<DepositStatus, Bilingual> = {
  NEW: b('New', 'New'),
  PROCESSING: b('Processing', 'Processing'),
  WAITING_CONFIRM: b('Waiting Confirm', 'Waiting Confirm'),
  DONE: b('Done', 'Done'),
  FAILED: b('Failed', 'Failed'),
};

/** Token classes from console-prototype.html:163-164. Each sets --c and --t. */
export const STATUS_CLASS: Record<DepositStatus, string> = {
  NEW: 's-new',
  PROCESSING: 's-proc',
  WAITING_CONFIRM: 's-wait',
  DONE: 's-done',
  FAILED: 's-fail',
};

/** The five reasons a deposit can wait for. `decisions.md` §2 listed seven; two were dropped 2026-10-15 (see migration 20261015000012). */
export type WaitingConfirmReason =
  | 'NO_CUSTOMER_MATCH'
  | 'MULTIPLE_CUSTOMERS'
  | 'CUSTOMER_SUSPENDED'
  | 'ROOROO_DEPOSIT_FAILED'
  | 'RISK_REJECTED'
  | 'RISK_TIMEOUT'
  | 'OTHER';

export const WAITING_CONFIRM_REASONS = [
  'NO_CUSTOMER_MATCH',
  'MULTIPLE_CUSTOMERS',
  'CUSTOMER_SUSPENDED',
  'ROOROO_DEPOSIT_FAILED',
  'RISK_REJECTED',
  'RISK_TIMEOUT',
  'OTHER',
] as const satisfies readonly WaitingConfirmReason[];

/** Ported from the prototype's `SUB` map (console-prototype.html:577). */
export const REASON_LABEL: Record<WaitingConfirmReason, Bilingual> = {
  NO_CUSTOMER_MATCH: b('Customer not matched', '客户未匹配'),
  MULTIPLE_CUSTOMERS: b('More than one customer', '匹配到多个客户'),
  CUSTOMER_SUSPENDED: b('Customer suspended or closed', '客户已暂停或关闭'),
  ROOROO_DEPOSIT_FAILED: b('RooRoo deposit failed', 'RooRoo 入账失败'),
  RISK_REJECTED: b('Risk rejected', '风控拒绝'),
  RISK_TIMEOUT: b('Risk timed out', '风控超时'),
  OTHER: b('Other', '其他'),
};
