import { escapeLike } from './escape-like';

describe('escapeLike', () => {
  it('escapes the two LIKE wildcards', () => {
    // Searching for '%' returned every row; searching for '_' did too.
    expect(escapeLike('%')).toBe('\\%');
    expect(escapeLike('_')).toBe('\\_');
    expect(escapeLike('100%')).toBe('100\\%');
    expect(escapeLike('USDT_ERC20')).toBe('USDT\\_ERC20');
  });

  it('escapes the escape character first, so it does not double back', () => {
    // '\%' must become '\\\%': the backslash escaped, then the percent escaped.
    expect(escapeLike('\\')).toBe('\\\\');
    expect(escapeLike('\\%')).toBe('\\\\\\%');
  });

  it('leaves an ordinary term alone', () => {
    for (const term of ['BCB-2026-100481', 'Harbour Lane Capital', 'INV-4471', '', '  ']) {
      expect(escapeLike(term)).toBe(term);
    }
  });

  it('leaves characters that are not wildcards alone, including regex ones', () => {
    // LIKE is not a regular expression: '.' and '*' match themselves and must not be touched.
    expect(escapeLike('a.b*c[d]')).toBe('a.b*c[d]');
  });
});
