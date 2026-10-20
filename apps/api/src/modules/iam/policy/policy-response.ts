export class SecurityPolicyResponse {
  readonly idleTimeoutMin!: number;
  readonly absoluteTimeoutMin!: number;
  readonly singleSession!: boolean;
  readonly maxFailedLogins!: number;
  readonly lockoutMin!: number;
  readonly passwordMinLength!: number;
  readonly approvalExpiryHours!: number | null;
  /** Days a closed customer stays in the lists before it is deleted (1 to 3650). */
  readonly closedCustomerRetentionDays!: number;
  /** Whether sign-in is limited to the addresses on the allowlist. Changed only by the database today. */
  readonly ipAllowlistEnabled!: boolean;
  readonly updatedAt!: string;
}

export class ApprovalPolicyItem {
  readonly requestType!: string;
  readonly name!: string;
  readonly description!: string;
  readonly mode!: 'LOG_ONLY' | 'DUAL_APPROVAL';
  /** Dual approval is not built for this kind yet: it stays LOG_ONLY and cannot be switched. */
  readonly locked!: boolean;
  readonly updatedAt!: string;
}

export class ApprovalPolicyListResponse {
  readonly rows!: ApprovalPolicyItem[];
}
