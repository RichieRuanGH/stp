/** A withdrawal order as the console sees it. Amounts are decimal strings. */
export class WithdrawalResponse {
  readonly withdrawalId!: string;
  readonly externalTransactionId!: string;
  readonly customerId!: string;
  readonly customerName!: string;
  readonly currency!: string;
  readonly amount!: string;
  readonly note!: string | null;
  readonly status!: 'PENDING' | 'PROCESSING' | 'DONE' | 'FAILED' | 'NEEDS_REVIEW';
  /** Why it failed or needs review. Null otherwise. */
  readonly failureReason!: string | null;
  /** RooRooEx's own id for the debit, once confirmed. */
  readonly roorooTransactionId!: string | null;
  readonly balanceAfter!: string | null;
  readonly availableAfter!: string | null;
  /** What the check at entry saw: RooRooEx's available balance, what was reserved, and when. */
  readonly roorooAvailableAtEntry!: string;
  readonly reservedAtEntry!: string;
  readonly checkedAt!: string;
  readonly enteredByName!: string;
  readonly resolvedByName!: string | null;
  readonly resolvedAt!: string | null;
  readonly resolutionNote!: string | null;
  readonly createdAt!: string;
  readonly updatedAt!: string;
}

export class WithdrawalEnteredResponse {
  readonly withdrawal!: WithdrawalResponse;
}

/** A request for a second person's approval, when manual withdrawals need one. */
export class WithdrawalRequestedResponse {
  readonly requestId!: string;
  readonly status!: 'PENDING';
}

export class WithdrawalListResponse {
  readonly rows!: WithdrawalResponse[];
  readonly total!: number;
}

export class WithdrawalHistoryResponse {
  readonly fromStatus!: string | null;
  readonly toStatus!: string;
  readonly changedByName!: string;
  readonly reason!: string | null;
  readonly changedAt!: string;
}

/** One call to RooRooEx. The request and response bodies stay in the database. */
export class WithdrawalCallResponse {
  readonly attemptNo!: number;
  readonly result!: 'SUCCESS' | 'RETRYABLE' | 'FATAL';
  readonly httpStatus!: number | null;
  readonly errorMessage!: string | null;
  readonly durationMs!: number;
  readonly calledAt!: string;
}

export class WithdrawalDetailResponse {
  readonly withdrawal!: WithdrawalResponse;
  readonly history!: WithdrawalHistoryResponse[];
  readonly calls!: WithdrawalCallResponse[];
}
