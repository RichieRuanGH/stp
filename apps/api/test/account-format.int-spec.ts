import {
  ACCOUNT_NUMBER_PATTERN,
  INSTITUTION_CODE_PATTERN,
  normaliseAccountPart,
} from '@stp/shared';
import { closeTestDatabase, testDatabase } from './db-harness';
import { sql } from 'kysely';

/**
 * The console's copy of the account rules must agree with the database's.
 *
 * `@stp/shared` carries the patterns so a form can complain before a request is sent; the
 * database (`customer.is_institution_code`, `is_account_number`, `normalise_account_part`) is
 * the authority. The console's SWIFT_ACCOUNT pattern once drifted from the database's and
 * accepted numbers the column refused — an operator's entry failing only after they pressed
 * Save. This runs the same samples through both and fails when they stop agreeing.
 */
const db = testDatabase();
afterAll(closeTestDatabase);

const SAMPLES = [
  '062000',
  '062-000',
  '1048 2231',
  '12',
  '123',
  '1234',
  '021000021',
  'NWBKGB2L',
  'nwbkgb2lxxx',
  '123456789012',
  'GB29 NWBK 6016 1331 9268 19',
  'A'.repeat(34),
  'A'.repeat(35),
  '- -',
  '',
  '  ',
  'é062000',
  '٠٦٢٠٠٠',
  'ß1234',
  'ı1234',
];

describe('the account rules, console against database', () => {
  it.each(SAMPLES)('agree about %j', async (typed) => {
    const row = await sql<{ n: string | null; inst: boolean | null; acct: boolean | null }>`
      select customer.normalise_account_part(${typed}) as n,
             customer.is_institution_code(customer.normalise_account_part(${typed})) as inst,
             customer.is_account_number(customer.normalise_account_part(${typed})) as acct
    `
      .execute(db)
      .then((r) => r.rows[0]);

    const normalised = normaliseAccountPart(typed);
    // The database says NULL for "nothing left"; the console says an empty string.
    expect(row?.n ?? '').toBe(normalised);
    expect(row?.inst ?? false).toBe(INSTITUTION_CODE_PATTERN.test(normalised));
    expect(row?.acct ?? false).toBe(ACCOUNT_NUMBER_PATTERN.test(normalised));
  });
});
