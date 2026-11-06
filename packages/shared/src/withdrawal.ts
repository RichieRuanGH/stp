import { b, type Bilingual } from './i18n/types';

/** `stp.dict_withdrawal_status`. */
export const WITHDRAWAL_STATUSES = [
  'PENDING',
  'PROCESSING',
  'DONE',
  'FAILED',
  'NEEDS_REVIEW',
] as const;

export type WithdrawalStatus = (typeof WITHDRAWAL_STATUSES)[number];

export const WITHDRAWAL_STATUS_LABEL: Readonly<Record<WithdrawalStatus, Bilingual>> = {
  PENDING: b('Pending', '待处理'),
  PROCESSING: b('Processing', '处理中'),
  DONE: b('Done', '已完成'),
  FAILED: b('Failed', '失败'),
  NEEDS_REVIEW: b('Needs review', '待核实'),
};

/** The badge classes `STATUS_CLASS` uses for the deposit statuses; the stylesheet has no others. */
export const WITHDRAWAL_STATUS_CLASS: Readonly<Record<WithdrawalStatus, string>> = {
  PENDING: 's-new',
  PROCESSING: 's-proc',
  DONE: 's-done',
  FAILED: 's-fail',
  NEEDS_REVIEW: 's-wait',
};

/**
 * The statuses whose amount is still committed to RooRooEx, or might be: the money is not yet
 * known to be gone or safe. A pending approval request reserves too, but it is not an order.
 */
export const RESERVING_STATUSES: readonly WithdrawalStatus[] = [
  'PENDING',
  'PROCESSING',
  'NEEDS_REVIEW',
];

export const isWithdrawalStatus = (value: string): value is WithdrawalStatus =>
  (WITHDRAWAL_STATUSES as readonly string[]).includes(value);
