export class ApprovalResponse {
  readonly requestId!: string;
  readonly type!: string;
  readonly typeName!: string;
  readonly status!: 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED' | 'EXPIRED';
  /** What it is about, in a few words. */
  readonly target!: string | null;
  readonly reason!: string;
  readonly requestedBy!: string;
  readonly requestedAt!: string;
  readonly decidedBy!: string | null;
  readonly decidedAt!: string | null;
  readonly decisionNote!: string | null;
  /** What was proposed. Account numbers and addresses are masked unless you may see them in full. */
  readonly proposed!: Record<string, unknown>;
  /** What it was before, for a change. */
  readonly before!: Record<string, unknown> | null;
  /** Whether you may approve or reject it now. */
  readonly canDecide!: boolean;
  /** Whether you may withdraw it (only the person who made it, while it waits). */
  readonly canCancel!: boolean;
}

export class ApprovalListResponse {
  readonly rows!: ApprovalResponse[];
  readonly total!: number;
}

export class ApprovalCountsResponse {
  /** Requests waiting for you to decide. */
  readonly pendingForMe!: number;
}

/** What approving did, for what should be shown once. */
export class ApproveResultResponse {
  readonly type!: string;
  /** A one-time password, for a new user or a reset login. Shown once; stored only as a hash. */
  readonly temporaryPassword?: string;
  readonly username?: string;
}
