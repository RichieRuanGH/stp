import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * Reads the integration-test database URL out of the repo-root `.env`.
 *
 * Read line by line rather than `source`d or parsed by a library: the file holds the old
 * Express system's configuration too, and this needs exactly one key out of it. (The same
 * reasoning as `stp/scripts/db.sh`.)
 */
export function testDatabaseUrl(): string {
  const fromEnv = process.env.STP_DATABASE_URL_TEST;
  if (fromEnv) return assertIsTestDatabase(fromEnv);

  const envPath = resolve(__dirname, '../../../../.env');
  let text: string;
  try {
    text = readFileSync(envPath, 'utf8');
  } catch {
    throw new Error(
      `Integration tests need STP_DATABASE_URL_TEST. It was not in the environment and ${envPath} could not be read.`,
    );
  }
  for (const line of text.split('\n')) {
    const at = line.indexOf('=');
    if (at < 0) continue;
    if (line.slice(0, at).trim() === 'STP_DATABASE_URL_TEST') {
      return assertIsTestDatabase(line.slice(at + 1).trim());
    }
  }
  throw new Error(`STP_DATABASE_URL_TEST is not set in ${envPath}.`);
}

/**
 * Refuses any database but `stp_db_test`.
 *
 * Integration tests write rows that cannot be deleted again — the schema's tables are
 * append-only by design. Pointed at `stp_db` by a mistyped variable they would quietly fill
 * the development database with test deposits, and no DELETE could undo it. The cost of this
 * check is one string comparison; the cost of not having it is a schema drop.
 */
function assertIsTestDatabase(url: string): string {
  const name = new URL(url).pathname.replace(/^\//, '');
  if (name !== 'stp_db_test') {
    throw new Error(
      `Refusing to run integration tests against database "${name}". Only stp_db_test is allowed.`,
    );
  }
  return url;
}
