import { afterEach, describe, expect, it, vi } from 'vitest';
import { safeStorage } from './safe-storage';

afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

describe('safeStorage', () => {
  it('round-trips a value', () => {
    safeStorage.set('stp-lang', 'zh');
    expect(safeStorage.get('stp-lang')).toBe('zh');
  });

  it('returns null for a missing key', () => {
    expect(safeStorage.get('stp-absent')).toBeNull();
  });

  // Review Focus 1: a blocked or absent localStorage must not break the console.
  it('returns null instead of throwing when reading throws', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('SecurityError: access denied');
      },
      setItem: () => undefined,
    });
    expect(() => safeStorage.get('stp-lang')).not.toThrow();
    expect(safeStorage.get('stp-lang')).toBeNull();
  });

  it('swallows a write that throws, so a quota error never breaks a click', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
    });
    expect(() => safeStorage.set('stp-lang', 'zh')).not.toThrow();
  });

  it('returns null when localStorage is absent entirely', () => {
    vi.stubGlobal('localStorage', undefined);
    expect(safeStorage.get('stp-lang')).toBeNull();
    expect(() => safeStorage.set('stp-lang', 'zh')).not.toThrow();
  });
});
