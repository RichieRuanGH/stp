import type { Bilingual } from '@stp/shared';
import { api } from './http';

/**
 * The external risk review, as the console reaches it. The API and the console agree on every
 * field name, so there is no translation here.
 */

export type RiskKind = 'deposit' | 'withdrawal';

export type RiskReviewStatus = 'SENT' | 'APPROVED' | 'REJECTED' | 'TIMEOUT' | 'SUPERSEDED';

export type RiskReview = {
  readonly reviewId: string;
  readonly requestNo: string;
  readonly status: RiskReviewStatus;
  /** Who decided: the risk party, or two people locally. Null until decided. */
  readonly decisionSource: 'VENDOR' | 'LOCAL_APPROVAL' | null;
  readonly decidedAt: string | null;
  readonly vendorRef: string | null;
  readonly reason: string | null;
  readonly previousReviewId: string | null;
  readonly approvalRequestId: string | null;
  readonly createdAt: string;
  readonly expiresAt: string;
};

export type RiskCompletion = {
  readonly reportId: string;
  readonly confirmSource: string;
  readonly rooRooTransactionId: string | null;
  readonly completedAt: string;
  readonly ackState: 'PENDING' | 'CONFIRMED' | 'DISCREPANCY';
  readonly ackedAt: string | null;
  readonly ackNote: string | null;
  /** Unanswered for longer than the setting allows. A prompt only: nothing waits on it. */
  readonly overdue: boolean;
};

export type RiskActions = {
  readonly reReview: boolean;
  readonly requestOverride: boolean;
  readonly cancelWithdrawal: boolean;
};

export type RiskSubject = {
  /** Newest first, superseded ones included. */
  readonly reviews: readonly RiskReview[];
  readonly completion: RiskCompletion | null;
  /** What the item allows now, whoever asks. The permission is checked when it is done. */
  readonly actions: RiskActions;
};

export type RiskPolicy = {
  readonly enabled: boolean;
  readonly timeoutMinutesDeposit: number;
  readonly timeoutMinutesWithdrawal: number;
  readonly reReviewEnabled: boolean;
  readonly overrideMinTimeouts: number;
  readonly completionAckOverdueMinutes: number;
  readonly updatedAt: string;
};

export type RiskPolicyPatch = Partial<Omit<RiskPolicy, 'updatedAt'>>;

/** What can be filtered on in the deposit and withdrawal lists. */
export type RiskState = 'WAITING' | 'REJECTED' | 'TIMEOUT' | 'ACK_DISCREPANCY';

/** What the risk filter offers. The API filters; the browser only chooses. */
export const RISK_STATE_OPTIONS: readonly { value: RiskState; label: Bilingual }[] = [
  { value: 'WAITING', label: { en: 'Waiting for risk', zh: '等待风控' } },
  { value: 'REJECTED', label: { en: 'Risk rejected', zh: '风控拒绝' } },
  { value: 'TIMEOUT', label: { en: 'Risk timed out', zh: '风控超时' } },
  { value: 'ACK_DISCREPANCY', label: { en: 'Completion disputed', zh: '回执有异议' } },
];

export const isRiskState = (v: string | null): v is RiskState =>
  RISK_STATE_OPTIONS.some((o) => o.value === v);

const base = (kind: RiskKind, id: string) => `/api/v1/risk/subjects/${kind}/${id}`;

export const getRiskSubject = (kind: RiskKind, id: string) => api.get<RiskSubject>(base(kind, id));

/** Sends a rejected or timed-out item back to the risk party. The same item only. */
export const requestReReview = (kind: RiskKind, id: string, note: string) =>
  api.post<undefined>(`${base(kind, id)}/re-review`, { note });

/** Asks for a timed-out review to be released locally. A second person must approve it. */
export const requestOverride = (kind: RiskKind, id: string, reason: string) =>
  api.post<{ readonly approvalRequestId: string }>(`${base(kind, id)}/override-request`, {
    reason,
  });

/** Cancels a withdrawal the risk review stopped, which frees its held amount. */
export const cancelWithdrawal = (id: string, reason: string) =>
  api.post<undefined>(`/api/v1/withdrawals/${id}/cancel`, { reason });

export const getRiskPolicy = () => api.get<RiskPolicy>('/api/v1/risk/policy');

export const updateRiskPolicy = (patch: RiskPolicyPatch) =>
  api.put<RiskPolicy>('/api/v1/risk/policy', patch);
