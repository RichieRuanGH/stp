/**
 * Small readers for adaptors. A payload is whatever arrived, so every one of these takes
 * `unknown` and answers `null` / `undefined` rather than throwing (the adaptor contract, rule 1).
 */

export function asRecord(value: unknown): Record<string, unknown> | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

/** A required string, trimmed. Empty becomes empty, which callers treat as missing. */
export function trimmed(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * An optional string: absent, null or blank all become null.
 *
 * '' in a text column would mean "nobody entered anything", which is what null already means,
 * and two spellings of the same fact make every later query ask for both.
 */
export function optional(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const t = value.trim();
  return t === '' ? null : t;
}

/** Accepts an ISO string or a Date. Rejects anything that parses to an invalid date. */
export function toDate(value: unknown): Date | null {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (typeof value !== 'string' || value.trim() === '') return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/** For error messages: says what arrived without quoting a value that may be sensitive. */
export function describe(value: unknown): string {
  if (value === null) return 'null';
  if (value === undefined) return 'nothing';
  return Array.isArray(value) ? 'an array' : typeof value;
}

/** Follows object keys. Anything that is not an object on the way down gives `undefined`. */
export function readPath(value: unknown, path: readonly string[]): unknown {
  let current: unknown = value;
  for (const key of path) {
    const record = asRecord(current);
    if (record === null) return undefined;
    current = record[key];
  }
  return current;
}

/** The names, in the order given, whose value is null, undefined or a blank string. */
export function missingFields(fields: Readonly<Record<string, unknown>>): string[] {
  return Object.entries(fields)
    .filter(([, v]) => v === null || v === undefined || (typeof v === 'string' && v.trim() === ''))
    .map(([name]) => name);
}

/**
 * A pair that identifies something only when whole: an institution code without an account
 * number (or the reverse) identifies nothing, so a half is dropped rather than stored.
 */
export function bothOrNeither(
  a: string | null,
  b: string | null,
): readonly [string | null, string | null] {
  return a !== null && b !== null ? [a, b] : [null, null];
}
