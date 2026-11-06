import {
  asRecord,
  bothOrNeither,
  describe as describeValue,
  missingFields,
  optional,
  readPath,
  toDate,
  trimmed,
} from './fields';

describe('asRecord', () => {
  it('accepts a plain object only', () => {
    expect(asRecord({ a: 1 })).toEqual({ a: 1 });
    expect(asRecord(null)).toBeNull();
    expect(asRecord([1])).toBeNull();
    expect(asRecord('x')).toBeNull();
    expect(asRecord(undefined)).toBeNull();
  });
});

describe('trimmed and optional', () => {
  it('trim a string and treat anything else as empty', () => {
    expect(trimmed('  a ')).toBe('a');
    expect(trimmed(5)).toBe('');
    expect(optional('  a ')).toBe('a');
    expect(optional('   ')).toBeNull();
    expect(optional(5)).toBeNull();
    expect(optional(null)).toBeNull();
  });
});

describe('toDate', () => {
  it('reads an ISO string or a Date and refuses the rest', () => {
    expect(toDate('2026-10-07T01:02:03.000Z')?.toISOString()).toBe('2026-10-07T01:02:03.000Z');
    expect(toDate(new Date('2026-10-07T00:00:00Z'))?.toISOString()).toBe(
      '2026-10-07T00:00:00.000Z',
    );
    expect(toDate('not a date')).toBeNull();
    expect(toDate('')).toBeNull();
    expect(toDate(12345)).toBeNull();
    expect(toDate(new Date('nope'))).toBeNull();
  });
});

describe('describe', () => {
  it('names the kind of value without quoting it', () => {
    expect(describeValue(null)).toBe('null');
    expect(describeValue(undefined)).toBe('nothing');
    expect(describeValue([1])).toBe('an array');
    expect(describeValue('secret-account-number')).toBe('string');
    expect(describeValue(5)).toBe('number');
  });
});

describe('readPath', () => {
  it('follows keys through objects and returns undefined on a break', () => {
    const value = { a: { b: { c: 7 } }, list: [1] };
    expect(readPath(value, ['a', 'b', 'c'])).toBe(7);
    expect(readPath(value, ['a', 'x', 'c'])).toBeUndefined();
    expect(readPath(value, ['list', '0'])).toBeUndefined();
    expect(readPath(null, ['a'])).toBeUndefined();
  });
});

describe('missingFields', () => {
  it('lists the names that are null, undefined or blank', () => {
    expect(missingFields({ id: 'x', currency: '', amount: null, created_at: undefined })).toEqual([
      'currency',
      'amount',
      'created_at',
    ]);
    expect(missingFields({ id: 'x', amount: 0 })).toEqual([]);
  });
});

describe('bothOrNeither', () => {
  it('keeps a pair and drops a half', () => {
    expect(bothOrNeither('062000', '1234')).toEqual(['062000', '1234']);
    expect(bothOrNeither('062000', null)).toEqual([null, null]);
    expect(bothOrNeither(null, '1234')).toEqual([null, null]);
    expect(bothOrNeither(null, null)).toEqual([null, null]);
  });
});
