import { describe, expect, it } from 'vitest';
import { passwordProblems, PASSWORD_MAX_LENGTH } from './password';

describe('passwordProblems', () => {
  it('accepts 10 to 20 characters with upper, lower and a special character', () => {
    expect(passwordProblems('Abcdefgh1!')).toEqual([]);
    expect(passwordProblems('Abcdefghijklmnopq!1x')).toEqual([]);
  });

  it('refuses too short and too long', () => {
    expect(passwordProblems('Ab1!defg')).toContain('TOO_SHORT');
    expect(passwordProblems(`Aa!${'x'.repeat(PASSWORD_MAX_LENGTH)}`)).toContain('TOO_LONG');
  });

  it('uses the policy minimum when it is higher than the floor', () => {
    expect(passwordProblems('Abcdefgh1!', 14)).toContain('TOO_SHORT');
    expect(passwordProblems('Abcdefgh1!', 5)).toEqual([]);
  });

  it('names what is missing', () => {
    expect(passwordProblems('abcdefghij!')).toEqual(['NO_UPPER']);
    expect(passwordProblems('ABCDEFGHIJ!')).toEqual(['NO_LOWER']);
    expect(passwordProblems('Abcdefghij1')).toEqual(['NO_SPECIAL']);
  });

  it('does not count a space or a digit as special', () => {
    expect(passwordProblems('Abcde fghij')).toContain('NO_SPECIAL');
    expect(passwordProblems('Abcdefghi12')).toContain('NO_SPECIAL');
  });
});
