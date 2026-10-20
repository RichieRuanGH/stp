import { describe, expect, it } from 'vitest';
import { b, resolve } from './types';

describe('bilingual helpers', () => {
  it('builds a frozen pair', () => {
    const v = b('Deposits', '入金');
    expect(v).toEqual({ en: 'Deposits', zh: '入金' });
  });

  it('resolves each language', () => {
    const v = b('Waiting Confirm', '待确认');
    expect(resolve(v, 'en')).toBe('Waiting Confirm');
    expect(resolve(v, 'zh')).toBe('待确认');
  });

  it('falls back to English when the Chinese string is empty', () => {
    expect(resolve(b('Other', ''), 'zh')).toBe('Other');
  });
});
