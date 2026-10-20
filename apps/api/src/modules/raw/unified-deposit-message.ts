/**
 * The unified deposit message: the one structure every channel's payload becomes.
 *
 * Transcribed from `docs/design/specs/adaptor-unified-deposit-message.md` §2. Each converted
 * message becomes one `stp.deposit_transaction` row with status NEW, and the original stays
 * unchanged in `raw.raw_message`.
 *
 * The envelope fields from §2.1 (`channelCode`, `sourceAddress`, `eventId`, `rawMessageId`,
 * `receivedAt`) are deliberately NOT here: the intake service already knows them, and a
 * channel adaptor that could set them could attribute a deposit to a channel it did not come
 * from. An adaptor reads a payload and reports what is in it; nothing more.
 */
export interface UnifiedDepositMessage {
  /** Fixed per channel. Decides which half of the fields below may be set. */
  readonly rail: 'FIAT' | 'CRYPTO';
  /**
   * The provider's transaction ID, unique per channel (`uq_txn_channel_provider_txn`). On
   * MANUAL it is what the operator typed, and the duplicate check ignores letter case
   * (`ux_txn_manual_txn_id_ci`).
   */
  readonly providerTxnId: string;
  /** Exactly as the channel gave it, trimmed only. No format check (decisions.md §3). */
  readonly currency: string;
  /** A decimal string above zero. Never a number: `numeric(38,18)` outgrows a float. */
  readonly amount: string;
  /** The provider's fee when it reports one. Not deducted. Zero and absent are different. */
  readonly feeAmount: string | null;
  /** The provider's own status text. Always a completed status: only those are converted. */
  readonly providerStatus: string;
  /** When the provider says the deposit happened, as distinct from when we received it. */
  readonly occurredAt: Date;

  // --- FIAT only -----------------------------------------------------------------------
  /** Display only; never matched on. */
  readonly senderAccountName: string | null;
  /**
   * The sender's bank account: the institution identifier (BSB, sort code, routing number,
   * BIC…) and the account number at it. Both or neither.
   *
   * As the channel gave them, trimmed. Normalising (letters and digits only, upper case) and
   * checking the formats is the database's job (`customer.check_account_parts`): the whitelist
   * is normalised by the same function, which is what makes the two sides compare equal. An
   * adaptor that normalised here would be a second copy of the rule.
   */
  readonly senderInstitutionCode: string | null;
  readonly senderAccountNumber: string | null;
  /** Stored and shown only; not unique, and never matched on. */
  readonly reference: string | null;
  /** Our account the money arrived in, for tracing. */
  readonly receivingAccount: string | null;

  // --- CRYPTO only ---------------------------------------------------------------------
  /** Missing is allowed: the deposit is stored and goes to Waiting Confirm. */
  readonly senderAddress: string | null;
  /** Upper case, so it compares equal to the whitelist. */
  readonly network: string | null;
  /** Required by `ck_txn_crypto`. Not used for matching. */
  readonly txHash: string | null;
  /** Tag or memo, for chains that use one. Part of the crypto match key when present. */
  readonly memoTag: string | null;
  /** Our wallet address that received it, for tracing. */
  readonly receivingAddress: string | null;

  // --- Not a deposit column ------------------------------------------------------------
  /**
   * A free-text note from the operator.
   *
   * `stp.deposit_transaction` has no note column; `stp.status_history.note` does. It is
   * carried here so the writer can put it on the NULL → NEW history row, which is where the
   * reason for a manual entry belongs.
   */
  readonly note: string | null;
}
