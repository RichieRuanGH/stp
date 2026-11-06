import { AMOUNT_PATTERN, type Bilingual } from '@stp/shared';
import { z } from 'zod';
import type { BalanceFigures } from '../../api/types';
import { compareDecimal, isPlainDecimal } from '../../lib/decimal';
import { english, type Translate } from '../../lib/account-schema';
import { TRANSACTION_ID_PATTERN } from '../manual/transaction-id';

const MSG = {
  currency: { en: 'Choose the currency to withdraw', zh: '请选择出金币种' },
  amountFormat: {
    en: 'Enter a plain decimal amount, for example 250.00',
    zh: '请输入普通小数金额，例如 250.00',
  },
  amountPositive: { en: 'Amount must be greater than zero', zh: '金额必须大于零' },
  txnId: { en: 'Transaction ID is required', zh: '请填写交易号' },
  txnIdFormat: {
    en: 'Use 1 to 64 letters, digits, underscore, dot or hyphen',
    zh: '请使用 1 到 64 位字母、数字、下划线、点或短横线',
  },
  note: { en: 'Keep the note under 1000 characters', zh: '备注请控制在 1000 字以内' },
} as const satisfies Record<string, Bilingual>;

/** The shape of the form. Whether the customer can cover the amount is `exceeds`, below. */
export function withdrawalSchema(t: Translate = english) {
  return z.object({
    transactionId: z
      .string()
      .trim()
      .min(1, t(MSG.txnId))
      .regex(TRANSACTION_ID_PATTERN, t(MSG.txnIdFormat)),
    currency: z.string().trim().min(1, t(MSG.currency)),
    amount: z
      .string()
      .regex(AMOUNT_PATTERN, t(MSG.amountFormat))
      .refine((v) => /[1-9]/.test(v), t(MSG.amountPositive)),
    note: z.string().trim().max(1000, t(MSG.note)).optional(),
  });
}

export type WithdrawalFormValues = z.infer<ReturnType<typeof withdrawalSchema>>;

/** The most that may be withdrawn in this currency; a currency the customer does not hold is zero. */
export function withdrawableOf(currency: string, figures: readonly BalanceFigures[]): string {
  return figures.find((f) => f.currency === currency)?.withdrawable ?? '0';
}

/**
 * Whether the amount is more than the customer can withdraw now. The server checks again on its
 * own figures; this tells the operator first, and keeps Save disabled.
 */
export function exceeds(
  amount: string,
  currency: string,
  figures: readonly BalanceFigures[],
): boolean {
  if (!isPlainDecimal(amount) || currency === '') return false;
  return compareDecimal(amount, withdrawableOf(currency, figures)) > 0;
}
