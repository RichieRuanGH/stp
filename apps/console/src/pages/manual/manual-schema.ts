import { AMOUNT_PATTERN, type Bilingual } from '@stp/shared';
import { z } from 'zod';
import { TRANSACTION_ID_PATTERN } from './transaction-id';
import { english, type Translate } from '../../lib/account-schema';

/**
 * Re-exported so this module stays the one place the manual form's rules are read from.
 * The definition and its reasoning live in `@stp/shared/amount`, shared with the API: two
 * copies of "what is a valid amount" is exactly how the SWIFT_ACCOUNT pattern drifted from
 * the database.
 */
export { AMOUNT_PATTERN };

/** Every validation message, in both languages. Resolved through `t` at schema build time. */
const MSG = {
  txnId: { en: 'Transaction ID is required', zh: '请填写交易号' },
  txnIdFormat: {
    en: 'Use 1 to 64 letters, digits, underscore, dot or hyphen',
    zh: '请使用 1 到 64 位字母、数字、下划线、点或短横线',
  },
  asset: {
    en: 'Choose a sender account: its asset is used',
    zh: '请选择付款账户，将使用其对应的资产',
  },
  amountFormat: {
    en: 'Enter a plain decimal amount, for example 12400.00',
    zh: '请输入普通小数金额，例如 12400.00',
  },
  amountPositive: { en: 'Amount must be greater than zero', zh: '金额必须大于零' },
  fee: {
    en: 'Enter a plain decimal amount, or leave it empty',
    zh: '请输入普通小数金额，或留空',
  },
  account: {
    en: 'Choose the sender account from the whitelist',
    zh: '请从白名单中选择付款账户',
  },
  txHash: {
    en: 'Transaction hash is required for a crypto deposit',
    zh: '加密入金必须填写交易哈希',
  },
  note: { en: 'Keep the note under 1000 characters', zh: '备注请控制在 1000 字以内' },
  senderName: {
    en: 'Keep the sender name under 200 characters',
    zh: '付款户名请控制在 200 字以内',
  },
  occurredAt: { en: 'Enter when the deposit arrived', zh: '请填写入金到账时间' },
  occurredFuture: {
    en: 'A deposit cannot have arrived in the future',
    zh: '入金到账时间不能晚于现在',
  },
} as const satisfies Record<string, Bilingual>;

export function amountSchemaFor(t: Translate) {
  return (
    z
      .string()
      .regex(AMOUNT_PATTERN, t(MSG.amountFormat))
      // A deposit of zero is not a deposit. Checked separately so the message can differ.
      .refine((v) => /[1-9]/.test(v), t(MSG.amountPositive))
  );
}

/** English variant, kept for callers and tests that do not care about language. */
export const amountSchema = amountSchemaFor(english);

/**
 * The manual-entry form schema. Its shape depends on the deposit kind — which is why it is a
 * function rather than a constant. Pages pass `useT()` so every message follows the console
 * language.
 */
export function manualSchema(kind: 'FIAT' | 'CRYPTO', t: Translate = english) {
  const amount = amountSchemaFor(t);
  const common = {
    /**
     * `decisions.md` §1: the transaction ID the operator types is the DUPLICATE KEY on
     * MANUAL, and the duplicate check ignores letter case (DB v0.7). It is required and
     * trimmed; it is NOT upper-cased here, because the value is stored as entered.
     */
    transactionId: z
      .string()
      .trim()
      .min(1, t(MSG.txnId))
      .regex(TRANSACTION_ID_PATTERN, t(MSG.txnIdFormat)),
    /** `decisions.md` §3: stored exactly as given, trimmed only. No format check. */
    asset: z.string().trim().min(1, t(MSG.asset)),
    grossAmount: amount,
    fee: z.string().refine((v) => v === '' || amount.safeParse(v).success, {
      message: t(MSG.fee),
    }),
    reference: z.string().trim(),
    receivingAccount: z.string().trim(),
    /** Bounded where the API bounds it (`ManualDepositDto.note`), so the form says it first. */
    note: z.string().trim().max(1000, t(MSG.note)).optional(),
    /**
     * When the money actually arrived, read off a statement — NOT when this form was filled
     * in. `stp.deposit_transaction.occurred_at` is NOT NULL and is the record of when the money
     * moved, so defaulting it to the moment of typing would record every manual entry as having
     * happened when it was typed. That is wrong, and nothing afterwards would reveal it.
     *
     * A future time is refused because it cannot be true and it catches the common typo —
     * a year entered as 2027. A few minutes of tolerance absorbs a clock that disagrees with
     * the server's.
     */
    occurredAt: z
      .string()
      .min(1, t(MSG.occurredAt))
      .refine((v) => !Number.isNaN(new Date(v).getTime()), t(MSG.occurredAt))
      .refine((v) => new Date(v).getTime() <= Date.now() + 5 * 60 * 1000, t(MSG.occurredFuture)),
  };

  /**
   * The sender's account is CHOSEN from the whitelist, not typed. The API fills in what the entry
   * stands for (institution code and account number, or network, address and memo), so the
   * browser holds only the entry's id — and a deposit can only be entered for an account the
   * system knows. Required on both kinds.
   */
  const account = { whitelistEntryId: z.string().min(1, t(MSG.account)) };

  if (kind === 'CRYPTO') {
    return z.object({
      ...common,
      ...account,
      /**
       * Required, as `ck_txn_crypto` and the adaptor require it. The form once had no field for
       * it, and the API refused every crypto entry the form sent.
       */
      txHash: z.string().trim().min(1, t(MSG.txHash)),
    });
  }

  return z.object({
    ...common,
    ...account,
    senderAccountName: z.string().trim().max(200, t(MSG.senderName)).optional(),
  });
}
