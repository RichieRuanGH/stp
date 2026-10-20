import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { safeStorage } from './safe-storage';

const KEY = 'stp-theme';

/**
 * `decisions.md` §8: theme follows the system. `light` and `dark` are explicit overrides.
 *
 * `system` is represented by the ABSENCE of `data-theme` on <html>, because the prototype's
 * dark block is `@media (prefers-color-scheme: dark){:root:not([data-theme="light"])}` —
 * only an absent attribute lets the media query decide.
 */
export type ThemePref = 'system' | 'light' | 'dark';

function readStored(): ThemePref {
  const v = safeStorage.get(KEY);
  return v === 'light' || v === 'dark' ? v : 'system';
}

function apply(pref: ThemePref): void {
  const el = document.documentElement;
  if (pref === 'system') el.removeAttribute('data-theme');
  else el.setAttribute('data-theme', pref);
}

type ThemeContextValue = { readonly theme: ThemePref; readonly setTheme: (t: ThemePref) => void };

const ThemeContext = createContext<ThemeContextValue | null>(null);

export function ThemeProvider({ children }: { readonly children: ReactNode }) {
  const [theme, setThemeState] = useState<ThemePref>(readStored);

  useEffect(() => {
    apply(theme);
  }, [theme]);

  const setTheme = useCallback((t: ThemePref) => {
    setThemeState(t);
    safeStorage.set(KEY, t);
  }, []);

  const value = useMemo(() => ({ theme, setTheme }), [theme, setTheme]);
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  const v = useContext(ThemeContext);
  if (!v) throw new Error('useTheme must be used inside <ThemeProvider>');
  return v;
}
