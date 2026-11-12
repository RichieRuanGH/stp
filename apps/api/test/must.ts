/**
 * The value, or a failure that says it was missing. For a test that has just shown a value is
 * there (a row it inserted, the first of a list it filled) and needs the type to know it too,
 * without the non-null assertion the lint rules forbid.
 */
export function must<T>(value: T | null | undefined, what = 'value'): T {
  if (value === null || value === undefined) throw new Error(`expected ${what} to be present`);
  return value;
}
