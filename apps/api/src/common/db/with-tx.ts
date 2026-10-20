import type { Queryable, Tx } from './db';

/**
 * Runs `work` in one transaction and returns its result.
 *
 * Every state change in this service goes through here, because the schema's rules are only
 * satisfiable inside a transaction: the audit event, and for customers and the whitelist the
 * `change_log` row, are checked by DEFERRABLE INITIALLY DEFERRED triggers that fire at COMMIT.
 * A change written without its audit event is accepted statement by statement and refused at
 * the end, so the unit of work is the transaction and nothing smaller.
 *
 * Given an open transaction, the work JOINS it rather than opening a second one. A nested
 * transaction on its own connection would commit independently of its caller, which is the
 * partial write the deferred triggers exist to prevent.
 *
 * Isolation is READ COMMITTED — PostgreSQL's default, and the level the schema was designed
 * against. The match engine's claim step relies on `FOR UPDATE SKIP LOCKED` rather than on a
 * stricter level, and optimistic locking (`row_version`) handles concurrent edits.
 */
export function withTx<T>(db: Queryable, work: (tx: Tx) => Promise<T>): Promise<T> {
  if (db.isTransaction) return work(db as Tx);
  return db.transaction().setIsolationLevel('read committed').execute(work);
}
