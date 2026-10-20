import { uuidv7 } from 'uuidv7';
import type { Tx } from '../../common/db/db';
import type { UnifiedDepositMessage } from './unified-deposit-message';

/**
 * Writes a converted message into the central transaction table.
 *
 * `stp.deposit_transaction` is the handoff between two flows: the raw layer produces rows with
 * status NEW, and the match engine consumes them. That boundary is kept by one rule — this file
 * only ever INSERTs, and never UPDATEs `status`. Status changes belong to `StatusService`,
 * which is the only code allowed to move a deposit along.
 */

export interface WriteDepositInput {
  /** The stored message this deposit was converted from (`fk_txn_raw_channel`). */
  readonly rawMessageId: string;
  readonly channelCode: string;
  /** The adaptor build that converted it, so a later fix can find the rows it produced. */
  readonly adaptorVersion: string;
  /** The operator for a manual entry, or the SYSTEM user for a webhook. */
  readonly actorUserId: string;
  readonly message: UnifiedDepositMessage;
}

/**
 * Inserts the deposit and its first status-history row, and returns `txn_id`.
 *
 * Must be called inside a transaction: the deposit and the history row that records its
 * creation are one fact.
 *
 * The sender's identity (institution code + account number, or network + address + tag) is
 * written as given. `stp.deposit_normalise_sender` normalises it on the way in with the same
 * functions the whitelist uses, which is what lets the match engine compare the two sides by
 * plain equality. Nothing here builds or checks a key.
 */
export async function writeDeposit(tx: Tx, input: WriteDepositInput): Promise<string> {
  const m = input.message;
  /**
   * UUIDv7, generated here rather than by the database (the guide, section 4). Version 7 holds
   * a millisecond timestamp in its high bits, so ids sort by creation time — which is what
   * makes paging and `order by txn_id` useful on a table that only grows.
   */
  const txnId = uuidv7();

  await tx
    .insertInto('stp.deposit_transaction')
    .values({
      txn_id: txnId,
      raw_message_id: input.rawMessageId,
      channel_code: input.channelCode,
      rail: m.rail,
      provider_txn_id: m.providerTxnId,
      currency: m.currency,
      // Strings all the way to the column. `numeric(38,18)` through a JavaScript number would
      // round silently, and the rounding would be in the amount credited to a customer.
      amount: m.amount,
      fee_amount: m.feeAmount,
      provider_status: m.providerStatus,
      adaptor_version: input.adaptorVersion,
      sender_account_name: m.senderAccountName,
      // As the channel gave them. The database normalises them as the row lands (letters and
      // digits upper-cased; an EVM address lower-cased); the original text stays in
      // raw.raw_message, which is the evidence.
      sender_institution_code: m.senderInstitutionCode,
      sender_account_number: m.senderAccountNumber,
      sender_address: m.senderAddress,
      network: m.network,
      memo_tag: m.memoTag,
      reference: m.reference,
      tx_hash: m.txHash,
      receiving_account: m.receivingAccount,
      receiving_address: m.receivingAddress,
      occurred_at: m.occurredAt,
      // status defaults to NEW; claimed_at, wc_reason, customer_id stays
      // null, which is what ck_txn_claimed, ck_txn_wc_reason and ck_txn_match_complete require
      // of a NEW row.
    })
    .execute();

  await tx
    .insertInto('stp.status_history')
    .values({
      txn_id: txnId,
      from_status: null,
      to_status: 'NEW',
      changed_by: input.actorUserId,
      // `stp.deposit_transaction` has no note column, so the operator's note lives here —
      // attached to the event that created the deposit, which is where a reason belongs.
      note: m.note,
    })
    .execute();

  return txnId;
}
