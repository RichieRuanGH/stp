import { resolve, type Bilingual, type Lang } from '@stp/shared';
import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import { safeStorage } from './safe-storage';

/** Same key the prototype uses, so a tester's choice carries over. */
const KEY = 'stp-lang';

function readStored(): Lang {
  const v = safeStorage.get(KEY);
  return v === 'zh' || v === 'en' ? v : 'en';
}

type LangContextValue = { readonly lang: Lang; readonly setLang: (l: Lang) => void };

const LangContext = createContext<LangContextValue | null>(null);

export function LangProvider({ children }: { readonly children: ReactNode }) {
  const [lang, setLangState] = useState<Lang>(readStored);

  const setLang = useCallback((l: Lang) => {
    setLangState(l);
    safeStorage.set(KEY, l);
    document.documentElement.lang = l === 'zh' ? 'zh-CN' : 'en';
  }, []);

  const value = useMemo(() => ({ lang, setLang }), [lang, setLang]);
  return <LangContext.Provider value={value}>{children}</LangContext.Provider>;
}

export function useLang(): LangContextValue {
  const v = useContext(LangContext);
  if (!v) throw new Error('useLang must be used inside <LangProvider>');
  return v;
}

/** Resolves a bilingual string against the active language. */
export function useT(): (v: Bilingual) => string {
  const { lang } = useLang();
  return useCallback((v: Bilingual) => resolve(v, lang), [lang]);
}
