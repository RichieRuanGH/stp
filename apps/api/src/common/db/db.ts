import { Kysely, PostgresDialect, type Transaction } from 'kysely';
import { Pool } from 'pg';
import type { AppConfig } from '../../config/app-config';
import type { DB } from './types';

/** A pooled handle on the database. */
export type Database = Kysely<DB>;

/** An open transaction. Every write in this codebase takes one of these, never a `Database`. */
export type Tx = Transaction<DB>;

/**
 * Something that can run a query: either the pool or an open transaction.
 *
 * Repository functions take this, so the same function works inside a transaction and in a
 * read-only query, and a caller cannot accidentally run half a state change outside one.
 */
export type Queryable = Database | Tx;

/** Injection token for the `Database`. */
export const DATABASE = 'DATABASE';

/**
 * The SYSTEM user. Automatic work (the match engine, crediting) acts as this user; human
 * actions use the signed-in user. `iam.user_account` holds it as `user_type = 'SYSTEM'`, and
 * several rules refuse it — `raw.raw_message.entered_by` and every `human_only` audit event —
 * so it is never a stand-in for "we do not know who did this".
 */
export const SYSTEM_USER_ID = '00000000-0000-7000-8000-000000000001';

/**
 * Builds the Kysely instance.
 *
 * `pg` returns `numeric` and `bigint` as strings, which is what this project needs and why no
 * type parsers are registered: `numeric(38,18)` amounts must never pass through a JavaScript
 * number, and `db.int8.int-spec.ts` pins that behaviour so an added parser cannot break it
 * quietly.
 */
export function createDatabase(config: AppConfig): Database {
  const pool = new Pool({
    connectionString: config.databaseUrl,
    max: config.dbPoolMax,
    // A query that hangs holds a pooled connection; an operator sees a spinner and retries,
    // which takes another one. Fail instead.
    connectionTimeoutMillis: 10_000,
    statement_timeout: 30_000,
  });
  return new Kysely<DB>({ dialect: new PostgresDialect({ pool }) });
}
