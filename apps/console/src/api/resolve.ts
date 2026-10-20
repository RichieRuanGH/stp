import type { DepositStatus, WaitingConfirmReason } from '@stp/shared';
import { api } from './http';

/**
 * What an operator can do to a deposit stuck in Waiting Confirm.
 *
 * Which of these a deposit offers depends on why it is waiting (`getResolution` says), so the
 * screen shows the few that help rather than all of them.
 */

/** What the API reports after a re-match. */
export type RematchOutcome = {
  readonly txnId: string;
  readonly result: 'MATCHED' | 'NO_MATCH' | 'MULTIPLE_CUSTOMERS' | 'CUSTOMER_SUSPENDED';
  /** PROCESSING when it matched, WAITING_CONFIRM when it did not. */
  readonly status: Extract<DepositStatus, 'PROCESSING' | 'WAITING_CONFIRM'>;
  /** What it is waiting on NOW, or null when it matched. */
  readonly reason: WaitingConfirmReason | null;
};

/**
 * Runs the match again for one deposit and reports what it decided.
 *
 * The answer is returned rather than inferred. A page that assumed success would tell the
 * operator a problem was solved when the re-match found nothing — which happens whenever they
 * added the wrong account, or the right one to the wrong customer.
 */
export async function rematchDeposit(txnId: string, customerId?: string): Promise<RematchOutcome> {
  return api.post<RematchOutcome>(
    `/api/v1/deposits/${txnId}/rematch`,
    customerId ? { customerId } : {},
  );
}

/** Closes a deposit without crediting anyone. The reason is required (decisions.md §5). */
export async function markDepositFailed(txnId: string, reason: string): Promise<void> {
  await api.post<{ txnId: string; status: 'FAILED' }>(`/api/v1/deposits/${txnId}/fail`, { reason });
}

/** What is wrong with a waiting deposit, and what the operator has to work with. */
export type Resolution = {
  readonly txnId: string;
  readonly status: string;
  readonly reason: WaitingConfirmReason | null;
  /** The latest note on the deposit's history: usually why it stopped. */
  readonly note: string | null;
  /** The customer the deposit is matched to (RooRoo failures). */
  readonly customer: {
    readonly customerId: string;
    readonly name: string;
    readonly status: string;
    readonly ledgerProvider: string | null;
    readonly ledgerCptyOrg: string | null;
    readonly ledgerCptyAccount: string | null;
  } | null;
  /** The customers the latest match looked at. */
  readonly candidates: readonly {
    readonly customerId: string;
    readonly name: string;
    readonly status: string;
    readonly hasAccount: boolean;
  }[];
  /** For ROOROO_DEPOSIT_FAILED: what the credit attempts left behind. */
  readonly failure: {
    /**
     * NOT_READY nothing sent, something unusable (see `problems`); NOT_SENT stopped before
     * sending; REFUSED Integral said no (`errorCode`); UNKNOWN no usable answer, may be credited;
     * CREDITED Integral accepted it but gave no transaction id.
     */
    readonly kind: 'NOT_READY' | 'NOT_SENT' | 'REFUSED' | 'UNKNOWN' | 'CREDITED';
    readonly errorCode: string | null;
    readonly message: string | null;
    readonly externalTransactionId: string;
    readonly attempts: number;
    readonly problems: readonly ('NO_ACCOUNT' | 'NO_CURRENCY_MAP' | 'BAD_AMOUNT')[];
  } | null;
};

export function getResolution(txnId: string): Promise<Resolution> {
  return api.get<Resolution>(`/api/v1/deposits/${txnId}/resolution`);
}

/** Tries a RooRoo-failed credit again, now, and reports where the deposit ended up. */
export function retryDepositCredit(
  txnId: string,
  resend = false,
): Promise<{ readonly txnId: string; readonly status: string; readonly reason: string | null }> {
  return api.post(`/api/v1/deposits/${txnId}/retry`, resend ? { resend: true } : {});
}

/** The credit was found on Integral: record its transaction id and finish the deposit. */
export async function confirmDepositCredited(
  txnId: string,
  rooRooTransactionId: string,
  reason?: string,
): Promise<{ readonly status: 'DONE' | 'PENDING'; readonly requestId?: string }> {
  return api.post(`/api/v1/deposits/${txnId}/confirm-credited`, {
    rooRooTransactionId,
    ...(reason ? { reason } : {}),
  });
}

/** Corrects the asset or the amount before a retry. */
export function editWaitingDeposit(
  txnId: string,
  changes: { readonly asset?: string; readonly grossAmount?: string; readonly note: string },
): Promise<{ readonly asset: string; readonly grossAmount: string }> {
  return api.patch(`/api/v1/deposits/${txnId}/details`, changes);
}

/** A sender's account in full. Sensitive: shown to someone who may see it, and not kept. */
export type SenderDetails = {
  readonly kind: 'FIAT' | 'CRYPTO';
  readonly currency: string;
  readonly accountName: string | null;
  readonly institutionCode: string | null;
  readonly accountNumber: string | null;
  readonly address: string | null;
  readonly network: string | null;
  readonly memoTag: string | null;
};

/** The sender of an unmatched deposit, to fill the form that puts it on a whitelist. */
export function getDepositSender(txnId: string): Promise<SenderDetails> {
  return api.get<SenderDetails>(`/api/v1/deposits/${txnId}/sender`);
}

/** The whitelist entry an operator confirmed, made from an unmatched deposit's sender. */
export type SenderEntry = {
  readonly reason?: string;
  readonly customerId: string;
  readonly label: string;
  readonly currency: string;
} & (
  | {
      readonly entryType: 'FIAT_ACCOUNT';
      readonly accountName?: string;
      readonly institutionCode: string;
      readonly accountNumber: string;
    }
  | {
      readonly entryType: 'CRYPTO_ADDRESS';
      readonly address: string;
      readonly network: string;
      readonly memoTag?: string;
    }
);

export function whitelistDepositSender(
  txnId: string,
  entry: SenderEntry,
): Promise<{ readonly entryId?: string; readonly requestId?: string }> {
  const { currency, ...rest } = entry;
  return api.post(`/api/v1/deposits/${txnId}/whitelist-sender`, {
    ...rest,
    currencies: [currency],
  });
}

/** One line of a deposit's history. */
export type HistoryEntry = {
  readonly at: string;
  readonly kind: 'STATUS' | 'ROOROO' | 'APPROVAL';
  readonly from: string | null;
  readonly to: string | null;
  readonly reason: string | null;
  readonly callResult: string | null;
  readonly attempt: number | null;
  readonly actor: string;
  readonly note: string | null;
};

export function getDepositHistory(txnId: string): Promise<readonly HistoryEntry[]> {
  return api.get<readonly HistoryEntry[]>(`/api/v1/deposits/${txnId}/history`);
}
