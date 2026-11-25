import { PAGE_SIZE } from '../lib/use-paging';
import type { Page } from './empty';
import { api, qs } from './http';
import type { RequestOpened } from './iam';
import type {
  EntryLock,
  EntrySession,
  ManualWithdrawalInput,
  ResolveWithdrawalInput,
  Withdrawal,
  WithdrawalDetail,
  WithdrawalQuery,
} from './types';

/**
 * Withdrawals, as the console reaches them. The API and the console agree on every field name, so
 * there is no translation here; what this module owns is the order of the calls and the two
 * headers a save needs.
 *
 * Amounts are strings from end to end. Nothing here turns one into a number.
 */

const SESSIONS = '/api/v1/withdrawals/entry-sessions';

/**
 * Chooses a customer: takes their entry lock and reads their live balance. Answers 409
 * `CUSTOMER_LOCKED` (with `details.heldByName`) if someone else is entering for them, unless
 * `takeOver` is true, which replaces their lock and is only sent after the operator has confirmed.
 */
export function startEntrySession(customerId: string, takeOver = false): Promise<EntrySession> {
  return api.post<EntrySession>(SESSIONS, { customerId, ...(takeOver ? { takeOver: true } : {}) });
}

/** Keeps the lock alive. Does not ask RooRooEx anything. */
export function renewEntrySession(token: string) {
  return api.post<{ expiresAt: string; hardExpiresAt: string }>(`${SESSIONS}/${token}/renew`);
}

/** Renews and reads the balance again. A failed read is 503 `BALANCE_UNAVAILABLE`; the lock stays. */
export function refreshEntrySession(token: string) {
  return api.post<EntrySession>(`${SESSIONS}/${token}/refresh`);
}

/** Releases the lock. `keepalive` lets it go out while the page is closing. */
export function endEntrySession(token: string, options?: { keepalive?: boolean }) {
  return api.delete<undefined>(`${SESSIONS}/${token}`, options);
}

/** The customers someone else is entering for, so the picker can grey them out. */
export async function listEntryLocks(exceptSession?: string): Promise<readonly EntryLock[]> {
  const { locks } = await api.get<{ locks: readonly EntryLock[] }>(
    `/api/v1/withdrawals/entry-locks${qs({ exceptSession })}`,
  );
  return locks;
}

/**
 * Enters a withdrawal. `idempotencyKey` identifies the REQUEST and the caller owns it, so a retry
 * after a lost answer carries the same key and gets the first answer back instead of a second
 * order. Answers either the stored order or, when a second person has to approve, a request.
 */
export function enterWithdrawal(
  input: ManualWithdrawalInput,
  sessionToken: string,
  idempotencyKey: string,
  /** Why, for the person who approves, when manual withdrawals need a second person. */
  reason?: string,
): Promise<{ readonly withdrawal: Withdrawal } | RequestOpened> {
  return api.post(
    '/api/v1/withdrawals/manual',
    {
      customerId: input.customerId,
      transactionId: input.transactionId,
      currency: input.currency,
      amount: input.amount,
      ...(input.note ? { note: input.note } : {}),
      ...(reason ? { reason } : {}),
    },
    { idempotencyKey, headers: { 'x-entry-session': sessionToken } },
  );
}

export async function listWithdrawals(q: WithdrawalQuery): Promise<Page<Withdrawal>> {
  const page = await api.get<{ rows: readonly Withdrawal[]; total: number }>(
    `/api/v1/withdrawals${qs({
      status: q.status === 'all' ? undefined : q.status,
      search: q.search,
      riskState: q.riskState,
      limit: PAGE_SIZE,
      offset: q.offset,
    })}`,
  );
  return { ...page, wired: true };
}

export function getWithdrawal(id: string): Promise<WithdrawalDetail> {
  return api.get<WithdrawalDetail>(`/api/v1/withdrawals/${id}`);
}

/** Closes a withdrawal whose outcome was not known. Calls nothing on RooRooEx. */
export function resolveWithdrawal(id: string, input: ResolveWithdrawalInput): Promise<Withdrawal> {
  return api.post<Withdrawal>(`/api/v1/withdrawals/${id}/resolve`, input);
}
