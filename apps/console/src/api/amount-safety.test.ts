import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));

function filesUnder(dir: string): string[] {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    // A guarded directory that does not exist yet (pages/ before Task 15) is not a failure.
    return [];
  }
  return entries.flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return filesUnder(full);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [full] : [];
  });
}

/**
 * Global Constraints: amounts are strings and must never pass through a float conversion.
 * The ESLint rule in stp/eslint.config.js is the primary guard; these tests are the ones that
 * still fail if someone disables the rule inline, because that is exactly how this class of
 * bug ships.
 */
describe('amount safety', () => {
  const guarded = [here, join(here, '..', 'pages')];

  it('never converts a value to a JS number in the api or page layer', () => {
    const offenders: string[] = [];
    for (const dir of guarded) {
      for (const file of filesUnder(dir)) {
        const src = readFileSync(file, 'utf8');
        if (/\bparseFloat\s*\(|\bparseInt\s*\(|\bNumber\s*\(/.test(src)) {
          offenders.push(file);
        }
      }
    }
    expect(offenders, `float conversion found in: ${offenders.join(', ')}`).toEqual([]);
  });

  it('never silences the rule with an eslint-disable', () => {
    const offenders: string[] = [];
    for (const dir of guarded) {
      for (const file of filesUnder(dir)) {
        const src = readFileSync(file, 'utf8');
        if (
          /eslint-disable.*no-restricted-globals|eslint-disable.*no-restricted-syntax/i.test(src)
        ) {
          offenders.push(file);
        }
      }
    }
    expect(offenders, `inline rule suppression found in: ${offenders.join(', ')}`).toEqual([]);
  });

  it('types every amount as a string in the api types', () => {
    const types = readFileSync(join(here, 'types.ts'), 'utf8');
    // The Money alias is the single place the decision lives; if it ever becomes `number`
    // every amount in the console silently loses precision.
    expect(types).toMatch(/export type Money = string/);
    expect(types).not.toMatch(/Money = number/);
    // No field may be typed as a bare number alongside an amount name.
    expect(types).not.toMatch(/(grossAmount|fee|amount)\s*:\s*number/i);
  });
});
