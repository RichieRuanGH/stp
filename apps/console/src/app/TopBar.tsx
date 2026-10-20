import { NAV, navItemByRoute, type Bilingual, type RoleKey } from '@stp/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useLocation } from 'react-router-dom';
import { SearchGlyph } from '../components/Icon';
import { useLang, useT } from './lang-state';
import { useAuth } from './auth-state';
import { useRole } from './role-state';
import { useTheme, type ThemePref } from './theme-state';

/** Prototype copy, console-prototype.html:492. */
const SEARCH_PLACEHOLDER = {
  en: 'Search transaction no, address, customer',
  zh: '搜索交易号、地址、客户',
} as const;
const SEARCH_DISABLED = {
  en: 'Search is not available until the API is connected',
  zh: '接入 API 后才可搜索',
} as const;
const OPEN_NAV = { en: 'Open navigation', zh: '打开导航' } as const;
const LANGUAGE = { en: 'Language', zh: '语言' } as const;
const SIGNED_IN_AS = { en: 'Signed in as', zh: '当前登录' } as const;
const SIGN_OUT = { en: 'Sign out', zh: '退出登录' } as const;

const THEME_ORDER: readonly ThemePref[] = ['system', 'light', 'dark'];
const THEME_LABEL: Record<ThemePref, Bilingual> = {
  system: { en: 'Theme: follows system', zh: '主题：跟随系统' },
  light: { en: 'Theme: light', zh: '主题：浅色' },
  dark: { en: 'Theme: dark', zh: '主题：深色' },
};

const ROLE_LABEL: Record<RoleKey, Bilingual> = {
  admin: { en: 'Admin', zh: '管理员' },
  operator: { en: 'Operator', zh: '操作员' },
  viewer: { en: 'Viewer', zh: '只读' },
};

/** Up to two initials: the first letters of the first two words, else the first two letters. */
function initialsOf(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const letters =
    words.length >= 2
      ? `${words[0]?.[0] ?? ''}${words[1]?.[0] ?? ''}`
      : (words[0] ?? '?').slice(0, 2);
  return letters.toUpperCase();
}

/**
 * The top bar, with the prototype's exact markup (console-prototype.html:380-387):
 * menu button, breadcrumbs, search with the `/` hint, language toggle, ◐ theme button, and
 * the signed-in user's name and role (display only).
 */
export function TopBar({ onMenu }: { readonly onMenu?: (() => void) | undefined }) {
  const t = useT();
  const { lang, setLang } = useLang();
  const { theme, setTheme } = useTheme();
  const { role } = useRole();
  const { user, signOut } = useAuth();
  const queryClient = useQueryClient();
  const { pathname } = useLocation();

  const item = navItemByRoute(pathname);
  const group = item ? NAV.find((g) => g.items.some((i) => i.id === item.id)) : undefined;

  const nextTheme = THEME_ORDER[(THEME_ORDER.indexOf(theme) + 1) % THEME_ORDER.length] ?? 'system';

  return (
    <header className="topbar">
      <button type="button" className="menu" id="menuBtn" aria-label={t(OPEN_NAV)} onClick={onMenu}>
        ☰
      </button>

      {/* The page title lives in each page's .pagehead; the top bar carries the crumbs. */}
      <div className="crumbs" id="crumbs">
        {item && group ? (
          <>
            <span>{t(group.title)}</span>
            <span>/</span>
            <b>{t(item.title)}</b>
          </>
        ) : (
          <b>STP Console</b>
        )}
      </div>

      <label className="top-search" title={t(SEARCH_DISABLED)}>
        <SearchGlyph />
        <input
          id="globalSearch"
          type="search"
          placeholder={t(SEARCH_PLACEHOLDER)}
          aria-label={t(SEARCH_PLACEHOLDER)}
          // No data source exists this phase; a search box that silently returns nothing is
          // worse than one that is visibly not ready.
          disabled
        />
        <span className="kbd">/</span>
      </label>

      <div className="lang" role="group" aria-label={t(LANGUAGE)}>
        <button type="button" aria-pressed={lang === 'en'} onClick={() => setLang('en')}>
          EN
        </button>
        <button type="button" aria-pressed={lang === 'zh'} onClick={() => setLang('zh')}>
          中文
        </button>
      </div>

      <button
        type="button"
        className="themebtn"
        id="themeBtn"
        aria-label={t(THEME_LABEL[theme])}
        title={t(THEME_LABEL[theme])}
        onClick={() => setTheme(nextTheme)}
      >
        ◐
      </button>

      {/* Who is signed in and in which role. Display only: there is nothing to switch. */}
      {user ? (
        <div className="who static" id="whoBtn" title={t(SIGNED_IN_AS)}>
          <span className="avatar" id="whoIni">
            {initialsOf(user.displayName)}
          </span>
          <span id="whoName">
            {user.displayName} · {t(ROLE_LABEL[role])}
          </span>
        </div>
      ) : null}

      {user ? (
        <button
          type="button"
          className="btn signout"
          onClick={() => {
            // The session ends on the server, then the screen goes to the login page. What this
            // person's session loaded is dropped too, so the next one to sign in starts clean.
            void signOut().then(() => queryClient.clear());
          }}
        >
          {t(SIGN_OUT)}
        </button>
      ) : null}
    </header>
  );
}
