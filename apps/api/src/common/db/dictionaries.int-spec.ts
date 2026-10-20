import {
  ADAPTOR_RESULTS,
  ERROR_RESOLUTIONS,
  DEPOSIT_STATUSES,
  WAITING_CONFIRM_REASONS,
} from '@stp/shared';
import { sql } from 'kysely';
import { closeTestDatabase, testDatabase } from '../../../test/db-harness';

const db = testDatabase();
afterAll(closeTestDatabase);

/**
 * The developer guide, section 4: "mirror them as TypeScript string unions in
 * `packages/shared`; a unit test checks the union matches the DB rows."
 *
 * Every one of these codes is a foreign key. A union that has drifted from its dictionary does
 * not fail type checking — it fails at write time, as a foreign-key violation on an operator's
 * deposit, and the message names a constraint rather than the stale constant. Dictionary rows
 * change through migrations, so the check belongs against the real database.
 */
const MIRRORS: readonly { table: string; union: readonly string[] }[] = [
  { table: 'raw.dict_adaptor_result', union: ADAPTOR_RESULTS },
  { table: 'raw.dict_error_resolution', union: ERROR_RESOLUTIONS },
  { table: 'stp.dict_txn_status', union: DEPOSIT_STATUSES },
  { table: 'stp.dict_wc_reason', union: WAITING_CONFIRM_REASONS },
];

describe('dictionary unions in @stp/shared', () => {
  it.each(MIRRORS)('matches $table exactly', async ({ table, union }) => {
    const { rows } = await sql<{ code: string }>`select code from ${sql.table(table)}`.execute(db);
    const inDatabase = rows.map((r) => r.code).sort();
    expect([...union].sort()).toEqual(inDatabase);
  });
});
