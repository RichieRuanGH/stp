import type { DepositKind, ManualDepositInput } from '../../api/types';

/**
 * Maps the validated form values to the request body for `POST /api/v1/deposits/manual`.
 *
 * - Empty optional text becomes `null`: "not given" and "given as empty" are different facts,
 *   and the columns are nullable.
 * - The sender's account is the whitelist entry that was chosen (`whitelistEntryId`); the API fills
 *   in its institution code and account number, or its network, address and memo. Nothing of the
 *   account is typed, so nothing of it is sent from here.
 * - Amounts stay strings end to end.
 */
export function toManualInput(
  values: Readonly<Record<string, unknown>>,
  kind: DepositKind,
): ManualDepositInput {
  const text = (k: string): string => {
    const v = values[k];
    return typeof v === 'string' ? v.trim() : '';
  };
  const optional = (k: string): string | null => text(k) || null;

  const fiat = kind === 'FIAT';
  return {
    channel: 'MANUAL',
    kind,
    transactionId: text('transactionId'),
    asset: text('asset'),
    grossAmount: text('grossAmount'),
    fee: optional('fee'),
    // `datetime-local` gives local wall-clock with no zone; `new Date()` reads it in the
    // browser's zone, which is the operator's, and `toISOString` makes it unambiguous.
    occurredAt: new Date(text('occurredAt')).toISOString(),
    // The sender's account is chosen from the whitelist; the API fills in what it stands for.
    whitelistEntryId: optional('whitelistEntryId'),
    senderInstitutionCode: null,
    senderAccountNumber: null,
    reference: fiat ? optional('reference') : null,
    senderAccountName: fiat ? optional('senderAccountName') : null,
    note: optional('note'),
    network: null,
    txHash: fiat ? null : optional('txHash'),
    senderAddress: null,
    tag: null,
    receivingAccount: optional('receivingAccount'),
  };
}
