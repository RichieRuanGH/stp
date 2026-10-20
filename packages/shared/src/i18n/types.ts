/** The two languages the console supports. `decisions.md` §8: EN/中文 toggle. */
export type Lang = 'en' | 'zh';

/**
 * Every user-facing string in the console is one of these. The prototype
 * (`docs/design/frontend/console-prototype.html`) writes its copy as `b(en, zh)` pairs and
 * this is the typed form of that pattern — the copy is already approved in both languages,
 * so it is ported rather than rewritten.
 */
export type Bilingual = { readonly en: string; readonly zh: string };

export function b(en: string, zh: string): Bilingual {
  return { en, zh };
}

/**
 * Resolves a pair against the active language, falling back to English when the requested
 * string is empty. A missing translation should show the English word, never a blank label.
 */
export function resolve(v: Bilingual, lang: Lang): string {
  return (lang === 'zh' ? v.zh : v.en) || v.en;
}
