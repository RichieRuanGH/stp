import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import type { Tx } from '../db/db';
import { mask } from './mask';

/** `audit.dict_outcome`. */
export type AuditOutcome = 'SUCCESS' | 'DENIED' | 'FAILED';

/** Who did it, and in which request. */
export interface AuditActor {
  /**
   * The signed-in user, or the SYSTEM user for automatic work. Null only for a failed login,
   * where there is no user yet — `ck_event_actor` allows that one case and requires
   * `attemptedUsername` with it.
   */
  readonly userId: string | null;
  /** Ties the event to the HTTP request or job run. The column is NOT NULL. */
  readonly requestId: string;
  readonly sessionId?: string | null;
  readonly clientIp?: string | null;
  readonly userAgent?: string | null;
  /** The username that was tried, for LOGIN_FAILED. */
  readonly attemptedUsername?: string | null;
}

export interface AuditInput {
  readonly actor: AuditActor;
  /** A code from `audit.dict_event_type`. The category is derived from it, never passed in. */
  readonly eventType: string;
  readonly outcome?: AuditOutcome;
  /** `schema.table`, matching the column's own pattern check. */
  readonly objectTable?: string | null;
  readonly objectId?: string | null;
  readonly before?: unknown;
  readonly after?: unknown;
  readonly detail?: Record<string, unknown>;
  readonly approvalRequestId?: string | null;
}

/**
 * Writes `audit.event_log` rows.
 *
 * Always inside the transaction that makes the change it describes. Thirteen deferred triggers
 * look for their audit event by `txid = txid_current()` and refuse the transaction at COMMIT
 * if it is not there, so this is not a reporting concern bolted on afterwards — it is part of
 * the write.
 *
 * `event_id`, `occurred_at`, `txid`, `prev_hash` and `row_hash` are set by
 * `audit.chain_event`, which is why they are absent here: the hash chain is only tamper-evident
 * if the database owns it.
 */
@Injectable()
export class AuditService {
  /** Must be called inside the same transaction as the change it describes. */
  async record(tx: Tx, e: AuditInput): Promise<void> {
    const a = e.actor;
    /**
     * The category comes from `audit.dict_event_type` in this same statement rather than from
     * a map in TypeScript. `fk_event_type_category` is composite on (event_type, category), so
     * a category that disagrees with the dictionary is a foreign-key error; deriving it in SQL
     * means it cannot disagree, and a new event type needs no change here.
     */
    const result = await sql<{ event_id: string }>`
      insert into audit.event_log (
        category, event_type, outcome,
        actor_user_id, attempted_username, session_id, client_ip, user_agent, request_id,
        object_table, object_id, approval_request_id,
        before_data, after_data, detail)
      select
        t.category, t.code, ${e.outcome ?? 'SUCCESS'},
        ${a.userId}::uuid, ${a.attemptedUsername ?? null}, ${a.sessionId ?? null}::uuid,
        ${a.clientIp ?? null}::inet, ${a.userAgent ?? null}, ${a.requestId},
        ${e.objectTable ?? null}, ${e.objectId ?? null}, ${e.approvalRequestId ?? null}::uuid,
        ${json(e.before)}::jsonb, ${json(e.after)}::jsonb, ${json(e.detail ?? {})}::jsonb
      from audit.dict_event_type t
      where t.code = ${e.eventType}
      returning event_id
    `.execute(tx);

    if (result.rows.length === 0) {
      // An unknown code selects no dictionary row, so the INSERT writes nothing and returns
      // success. Left alone, the transaction then fails at COMMIT complaining about a missing
      // audit event, which says nothing about the misspelled code that caused it.
      throw new Error(
        `Unknown audit event type "${e.eventType}". Add it to audit.dict_event_type in a migration, or use an existing code.`,
      );
    }
  }
}

/** `before`/`after` are masked here, so no caller can forget to. */
function json(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  return JSON.stringify(mask(value));
}
