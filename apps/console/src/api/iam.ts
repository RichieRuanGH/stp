import { PAGE_SIZE } from '../lib/use-paging';
import { api, qs } from './http';

/**
 * Users, roles, the access policy and the approval queue.
 *
 * Changes that need a second person answer `{ requestId, status: 'PENDING' }` and change nothing
 * yet; the rest take effect at once. The console says which it was, so nobody believes a change
 * they only asked for has happened.
 */

// ---- requests ------------------------------------------------------------------------------

/** A request was opened: nothing has changed yet. */
export type RequestOpened = { readonly requestId: string; readonly status: 'PENDING' };

/** Whether a change was only asked for (a second person has to approve it) rather than made. */
export function isRequested(result: unknown): result is RequestOpened {
  return typeof result === 'object' && result !== null && 'requestId' in result;
}

/** Which kinds of change currently need a second person: `{ CUSTOMER_UPDATE: true, … }`. */
export const approvalsRequired = () =>
  api.get<Readonly<Record<string, boolean>>>('/api/v1/approvals/required');

// ---- users ---------------------------------------------------------------------------------

export type UserRole = { readonly roleId: string; readonly code: string; readonly name: string };

export type ConsoleUser = {
  readonly userId: string;
  readonly username: string;
  readonly displayName: string;
  readonly email: string | null;
  readonly status: 'ACTIVE' | 'DISABLED';
  readonly roles: readonly UserRole[];
  readonly mustChangePassword: boolean;
  readonly lastSignIn: string | null;
  readonly pendingRequests: number;
  readonly createdAt: string;
};

export type UserQuery = {
  readonly search: string;
  readonly status: '' | 'ACTIVE' | 'DISABLED';
  readonly offset?: number | undefined;
};

export function listUsers(q: UserQuery) {
  return api.get<{ rows: readonly ConsoleUser[]; total: number }>(
    `/api/v1/users${qs({ search: q.search, status: q.status, limit: PAGE_SIZE, offset: q.offset })}`,
  );
}

/**
 * A change to a user that was made at once (not asked for). A new user or a reset login carries
 * its one-time password here — the only time it is ever shown.
 */
export type UserChanged = {
  readonly userId: string;
  readonly username?: string;
  readonly role?: string;
  readonly temporaryPassword?: string;
};

/** Either asked for (a second person has to approve it) or made. */
export type UserChangeResult = RequestOpened | UserChanged;

/** The email is also the username they sign in with (not case sensitive; stored lower case). */
export const createUser = (b: { email: string; displayName: string; reason?: string }) =>
  api.post<UserChangeResult>('/api/v1/users', b);

export const updateUser = (id: string, b: { displayName?: string }) =>
  api.patch<{ ok: true }>(`/api/v1/users/${id}`, b);

export const disableUser = (id: string, reason?: string) =>
  api.post<{ ok: true }>(`/api/v1/users/${id}/disable`, reason ? { reason } : {});

export const reactivateUser = (id: string, reason?: string) =>
  api.post<UserChangeResult>(`/api/v1/users/${id}/reactivate`, reason ? { reason } : {});

export const grantRole = (id: string, roleId: string, reason?: string) =>
  api.post<UserChangeResult>(`/api/v1/users/${id}/roles`, {
    roleId,
    ...(reason ? { reason } : {}),
  });

export const revokeRole = (id: string, roleId: string) =>
  api.delete<{ ok: true }>(`/api/v1/users/${id}/roles/${roleId}`);

export const resetCredential = (id: string, reason?: string) =>
  api.post<UserChangeResult>(`/api/v1/users/${id}/reset-credential`, reason ? { reason } : {});

export const endUserSessions = (id: string) =>
  api.post<{ ended: number }>(`/api/v1/users/${id}/end-sessions`, {});

// ---- roles ---------------------------------------------------------------------------------

export type Permission = {
  readonly code: string;
  readonly group: string;
  readonly name: string;
  readonly description: string;
};

export type Role = {
  readonly roleId: string;
  readonly code: string;
  readonly name: string;
  readonly description: string;
  readonly builtin: boolean;
  readonly permissions: readonly string[];
  readonly users: number;
};

export const listPermissions = () =>
  api.get<{ rows: readonly Permission[] }>('/api/v1/permissions');

export const listRoles = () => api.get<{ rows: readonly Role[] }>('/api/v1/roles');

export const createRole = (b: {
  roleCode: string;
  name: string;
  description: string;
  permissions: readonly string[];
}) => api.post<{ roleId: string }>('/api/v1/roles', b);

export const updateRole = (
  id: string,
  b: { name?: string; description?: string; permissions?: readonly string[] },
) => api.patch<{ ok: true }>(`/api/v1/roles/${id}`, b);

export const deleteRole = (id: string) => api.delete<{ ok: true }>(`/api/v1/roles/${id}`);

// ---- access policy -------------------------------------------------------------------------

export type SecurityPolicy = {
  readonly idleTimeoutMin: number;
  readonly absoluteTimeoutMin: number;
  readonly singleSession: boolean;
  readonly maxFailedLogins: number;
  readonly lockoutMin: number;
  readonly passwordMinLength: number;
  readonly approvalExpiryHours: number | null;
  /** Days a closed customer stays in the lists before it is deleted. */
  readonly closedCustomerRetentionDays: number;
  readonly ipAllowlistEnabled: boolean;
  readonly updatedAt: string;
};

export const getSecurityPolicy = () => api.get<SecurityPolicy>('/api/v1/security-policy');

export const updateSecurityPolicy = (
  b: Partial<Omit<SecurityPolicy, 'ipAllowlistEnabled' | 'updatedAt'>>,
) => api.put<{ ok: true }>('/api/v1/security-policy', b);

export type ApprovalMode = 'LOG_ONLY' | 'DUAL_APPROVAL';

export type ApprovalPolicyItem = {
  readonly requestType: string;
  readonly name: string;
  readonly description: string;
  readonly mode: ApprovalMode;
  /** Users, roles and logins are always dual. */
  readonly locked: boolean;
  readonly updatedAt: string;
};

export const listApprovalPolicy = () =>
  api.get<{ rows: readonly ApprovalPolicyItem[] }>('/api/v1/approval-policy');

export const setApprovalMode = (requestType: string, mode: ApprovalMode) =>
  api.put<{ ok: true }>(`/api/v1/approval-policy/${requestType}`, { mode });

// ---- approval queue ------------------------------------------------------------------------

export type ApprovalStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED' | 'EXPIRED';

export type Approval = {
  readonly requestId: string;
  readonly type: string;
  readonly typeName: string;
  readonly status: ApprovalStatus;
  readonly target: string | null;
  readonly reason: string;
  readonly requestedBy: string;
  readonly requestedAt: string;
  readonly decidedBy: string | null;
  readonly decidedAt: string | null;
  readonly decisionNote: string | null;
  readonly proposed: Readonly<Record<string, unknown>>;
  readonly before: Readonly<Record<string, unknown>> | null;
  readonly canDecide: boolean;
  readonly canCancel: boolean;
};

export type ApprovalQuery = {
  readonly status: '' | ApprovalStatus;
  readonly mine: boolean;
  readonly offset?: number | undefined;
};

export const listApprovals = (q: ApprovalQuery) =>
  api.get<{ rows: readonly Approval[]; total: number }>(
    `/api/v1/approvals${qs({
      status: q.status,
      mine: q.mine ? 'true' : undefined,
      limit: PAGE_SIZE,
      offset: q.offset,
    })}`,
  );

export const approvalCounts = () => api.get<{ pendingForMe: number }>('/api/v1/approvals/counts');

/** What approving made: a one-time password for a new or reset login, shown once. */
export type ApproveResult = {
  readonly type: string;
  readonly temporaryPassword?: string;
  readonly username?: string;
};

export const approveRequest = (id: string, note?: string) =>
  api.post<ApproveResult>(`/api/v1/approvals/${id}/approve`, note ? { note } : {});

export const rejectRequest = (id: string, note: string) =>
  api.post<{ ok: true }>(`/api/v1/approvals/${id}/reject`, { note });

export const cancelRequest = (id: string) =>
  api.post<{ ok: true }>(`/api/v1/approvals/${id}/cancel`, {});
