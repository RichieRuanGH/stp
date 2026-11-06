import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { Queryable, Tx } from '../../common/db/db';
import { LOCK_HARD_CAP_SECONDS, LOCK_LEASE_SECONDS } from './withdrawal.constants';

/** A held entry lock. `sessionToken` is the secret that proves the holder. */
export interface LockLease {
  readonly customerId: string;
  readonly sessionToken: string;
  readonly heldBy: string;
  readonly acquiredAt: Date;
  readonly renewedAt: Date;
  readonly expiresAt: Date;
  readonly hardExpiresAt: Date;
}

/** Who holds a lock, as another operator is told. Never the token. */
export interface LockHolder {
  readonly customerId: string;
  readonly heldBy: string;
  readonly heldByName: string;
  readonly acquiredAt: Date;
  readonly renewedAt: Date;
}

interface LeaseRow {
  customer_id: string;
  session_token: string;
  held_by: string;
  acquired_at: Date;
  renewed_at: Date;
  expires_at: Date;
  hard_expires_at: Date;
}

const leaseOf = (r: LeaseRow): LockLease => ({
  customerId: r.customer_id,
  sessionToken: r.session_token,
  heldBy: r.held_by,
  acquiredAt: r.acquired_at,
  renewedAt: r.renewed_at,
  expiresAt: r.expires_at,
  hardExpiresAt: r.hard_expires_at,
});

interface HolderRow {
  customer_id: string;
  held_by: string;
  display_name: string;
  acquired_at: Date;
  renewed_at: Date;
}

const holderOf = (r: HolderRow): LockHolder => ({
  customerId: r.customer_id,
  heldBy: r.held_by,
  heldByName: r.display_name,
  acquiredAt: r.acquired_at,
  renewedAt: r.renewed_at,
});

/** A lock is live while neither its lease nor its hard cap has run out. */
const LIVE = sql`l.expires_at >= now() and l.hard_expires_at > now()`;

const LEASE = sql`now() + make_interval(secs => ${LOCK_LEASE_SECONDS})`;
const CAP = sql`now() + make_interval(secs => ${LOCK_HARD_CAP_SECONDS})`;

/** The live holder of a customer's lock, if there is one. */
async function liveHolder(q: Queryable, customerId: string): Promise<LockHolder | null> {
  const r = await sql<HolderRow>`
    select l.customer_id, l.held_by, u.display_name, l.acquired_at, l.renewed_at
      from stp.withdrawal_entry_lock l
      join iam.user_account u on u.user_id = l.held_by
     where l.customer_id = ${customerId}::uuid and ${LIVE}`.execute(q);
  return r.rows[0] ? holderOf(r.rows[0]) : null;
}

/**
 * Takes the customer's lock if it is free or has run out. One statement, so two callers racing
 * for it cannot both win: the second waits for the first's row and then finds it live.
 */
export async function acquireLock(
  tx: Tx,
  customerId: string,
  userId: string,
): Promise<{ lease: LockLease } | { heldBy: LockHolder }> {
  const r = await sql<LeaseRow>`
    insert into stp.withdrawal_entry_lock as l
      (customer_id, session_token, held_by, acquired_at, renewed_at, expires_at, hard_expires_at)
    values (${customerId}::uuid, ${randomUUID()}::uuid, ${userId}::uuid, now(), now(), ${LEASE}, ${CAP})
    on conflict (customer_id) do update
      set session_token = excluded.session_token, held_by = excluded.held_by,
          acquired_at = excluded.acquired_at, renewed_at = excluded.renewed_at,
          expires_at = excluded.expires_at, hard_expires_at = excluded.hard_expires_at
      where l.expires_at < now() or l.hard_expires_at <= now()
    returning l.*`.execute(tx);
  if (r.rows[0]) return { lease: leaseOf(r.rows[0]) };
  const holder = await liveHolder(tx, customerId);
  // The holder released it between the two statements: take it on the caller's next try.
  if (!holder) return acquireLock(tx, customerId, userId);
  return { heldBy: holder };
}

/**
 * Takes the lock whoever holds it. The previous live holder is returned for the audit and for
 * telling them. Reads the row `FOR UPDATE` first, so a submit that already holds it finishes
 * before the swap, and one that comes later no longer finds its token.
 */
export async function takeOverLock(
  tx: Tx,
  customerId: string,
  userId: string,
): Promise<{ lease: LockLease; previous: LockHolder | null }> {
  await sql`select 1 from stp.withdrawal_entry_lock
             where customer_id = ${customerId}::uuid for update`.execute(tx);
  const previous = await liveHolder(tx, customerId);
  const r = await sql<LeaseRow>`
    insert into stp.withdrawal_entry_lock as l
      (customer_id, session_token, held_by, acquired_at, renewed_at, expires_at, hard_expires_at)
    values (${customerId}::uuid, ${randomUUID()}::uuid, ${userId}::uuid, now(), now(), ${LEASE}, ${CAP})
    on conflict (customer_id) do update
      set session_token = excluded.session_token, held_by = excluded.held_by,
          acquired_at = excluded.acquired_at, renewed_at = excluded.renewed_at,
          expires_at = excluded.expires_at, hard_expires_at = excluded.hard_expires_at
    returning l.*`.execute(tx);
  return { lease: leaseOf(r.rows[0] as LeaseRow), previous };
}

/** Extends a live lease, never past its hard cap. Null when the token is unknown or has run out. */
export async function renewLock(q: Queryable, token: string): Promise<LockLease | null> {
  const r = await sql<LeaseRow>`
    update stp.withdrawal_entry_lock as l
       set renewed_at = now(), expires_at = least(${LEASE}, l.hard_expires_at)
     where l.session_token = ${token}::uuid and ${LIVE}
    returning l.*`.execute(q);
  return r.rows[0] ? leaseOf(r.rows[0]) : null;
}

export async function releaseLock(q: Queryable, token: string): Promise<boolean> {
  const r = await sql`delete from stp.withdrawal_entry_lock
                       where session_token = ${token}::uuid`.execute(q);
  return Number(r.numAffectedRows ?? 0) > 0;
}

/** Removes a customer's lock whoever holds it. Returns the live holder that was removed. */
export async function forceRelease(tx: Tx, customerId: string): Promise<LockHolder | null> {
  const holder = await liveHolder(tx, customerId);
  await sql`delete from stp.withdrawal_entry_lock where customer_id = ${customerId}::uuid`.execute(
    tx,
  );
  return holder;
}

/**
 * The lock a submit must hold, read `FOR UPDATE` so nothing can swap it away until the submit's
 * transaction ends. Null when the token is not this customer's live lock.
 */
export async function lockRowForSubmit(
  tx: Tx,
  token: string,
  customerId: string,
  userId?: string,
): Promise<LockLease | null> {
  const r = await sql<LeaseRow>`
    select l.* from stp.withdrawal_entry_lock l
     where l.session_token = ${token}::uuid and l.customer_id = ${customerId}::uuid and ${LIVE}
       and (${userId ?? null}::uuid is null or l.held_by = ${userId ?? null}::uuid)
       for update`.execute(tx);
  return r.rows[0] ? leaseOf(r.rows[0]) : null;
}

/** The same lock without holding it: for refusing early, before RooRooEx is asked anything. */
export async function liveLockFor(
  q: Queryable,
  token: string,
  customerId: string,
  userId: string,
): Promise<boolean> {
  const r = await sql`
    select 1 from stp.withdrawal_entry_lock l
     where l.session_token = ${token}::uuid and l.customer_id = ${customerId}::uuid
       and l.held_by = ${userId}::uuid and ${LIVE}`.execute(q);
  return r.rows.length > 0;
}

export async function deleteLockByToken(tx: Tx, token: string): Promise<void> {
  await sql`delete from stp.withdrawal_entry_lock where session_token = ${token}::uuid`.execute(tx);
}

/** Every live lock, for greying customers out. `exceptToken` leaves out the caller's own. */
export async function listActiveLocks(q: Queryable, exceptToken?: string): Promise<LockHolder[]> {
  const r = await sql<HolderRow>`
    select l.customer_id, l.held_by, u.display_name, l.acquired_at, l.renewed_at
      from stp.withdrawal_entry_lock l
      join iam.user_account u on u.user_id = l.held_by
     where ${LIVE}
       and (${exceptToken ?? null}::uuid is null or l.session_token <> ${exceptToken ?? null}::uuid)
     order by l.acquired_at`.execute(q);
  return r.rows.map(holderOf);
}
