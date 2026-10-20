import { NAV, type NavGroup, type NavItem } from '@stp/shared';
import { useCallback, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { NavLink, useLocation } from 'react-router-dom';
import { approvalCounts } from '../api/iam';
import { BrandMark, Chevron, Icon } from '../components/Icon';
import { HealthStatus } from './HealthStatus';
import { useLang, useT } from './lang-state';
import { useRole } from './role-state';
import { safeStorage } from './safe-storage';

/** Same key the prototype uses, so a reviewer's collapsed groups carry over. */
const COLLAPSE_KEY = 'stp-nav-collapsed';

type Collapsed = Readonly<Record<string, true>>;

function readCollapsed(): Collapsed {
  const raw = safeStorage.get(COLLAPSE_KEY);
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return {};
    // Keep only the `true` entries, so a hand-edited or stale value cannot inject anything.
    return Object.fromEntries(
      Object.entries(parsed as Record<string, unknown>).filter(([, v]) => v === true),
    ) as Collapsed;
  } catch {
    return {};
  }
}

const PLANNED = { en: 'Planned', zh: '规划中' } as const;
const VERSION = { en: 'Phase 1-dev', zh: '第一阶段-开发' } as const;
const EXPAND_ALL = { en: 'Expand all', zh: '全部展开' } as const;
const COLLAPSE_ALL = { en: 'Collapse all', zh: '全部折叠' } as const;
const HIDE_RAIL = { en: 'Collapse the menu', zh: '收起菜单' } as const;
const SHOW_RAIL = { en: 'Expand the menu', zh: '展开菜单' } as const;
const NAV_LABEL = { en: 'Main navigation', zh: '主导航' } as const;
const CURRENT_PAGE = { en: 'current page', zh: '当前页面' } as const;

/**
 * The navigation rail, rendering the prototype's exact markup (console-prototype.html:370-376
 * for the frame, :597-601 for groups and items). Class names are unchanged so
 * styles/prototype.css applies as-is.
 */
export function NavRail({
  open = false,
  collapsed: railCollapsed = false,
  onToggleRail,
}: {
  /** The narrow-screen drawer is showing. */
  readonly open?: boolean;
  /** The menu is folded to its icons (wide screens). */
  readonly collapsed?: boolean;
  readonly onToggleRail?: () => void;
}) {
  const t = useT();
  const { lang } = useLang();
  const { role } = useRole();
  const { pathname } = useLocation();
  const [collapsed, setCollapsed] = useState<Collapsed>(readCollapsed);

  const toggle = useCallback((groupId: string) => {
    setCollapsed((prev) => {
      // Rebuilt without the key rather than `delete`d (no-dynamic-delete).
      const next: Record<string, true> = Object.fromEntries(
        Object.entries(prev).filter(([id]) => id !== groupId),
      );
      if (!prev[groupId]) next[groupId] = true;
      safeStorage.set(COLLAPSE_KEY, JSON.stringify(next));
      return next;
    });
  }, []);

  /** Every group at once. The group holding the current page stays open either way. */
  const setAll = useCallback((closed: boolean) => {
    const next: Record<string, true> = closed
      ? Object.fromEntries(NAV.map((g) => [g.id, true as const]))
      : {};
    safeStorage.set(COLLAPSE_KEY, JSON.stringify(next));
    setCollapsed(next);
  }, []);

  /** Groups with at least one item this role may see, items filtered to that role. */
  const groups: readonly NavGroup[] = useMemo(
    () =>
      NAV.map((g) => ({ ...g, items: g.items.filter((i) => i.roles.includes(role)) })).filter(
        (g) => g.items.length > 0,
      ),
    [role],
  );

  const activeGroupId = useMemo(
    () => groups.find((g) => g.items.some((i) => i.route === pathname))?.id,
    [groups, pathname],
  );

  return (
    <aside className={`rail${open ? ' open' : ''}`} id="rail" lang={lang}>
      <div className="brand">
        <BrandMark />
        <div className="brandname">
          <b>STP Console</b>
        </div>
        {onToggleRail ? (
          <button
            type="button"
            className="railtoggle"
            aria-label={t(railCollapsed ? SHOW_RAIL : HIDE_RAIL)}
            title={t(railCollapsed ? SHOW_RAIL : HIDE_RAIL)}
            aria-expanded={!railCollapsed}
            onClick={onToggleRail}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d={railCollapsed ? 'M9 6l6 6-6 6' : 'M15 6l-6 6 6 6'} />
            </svg>
          </button>
        ) : null}
      </div>

      <div className="navtools">
        <button type="button" onClick={() => setAll(false)}>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M7 7l5 5 5-5M7 13l5 5 5-5" />
          </svg>
          <span>{t(EXPAND_ALL)}</span>
        </button>
        <button type="button" onClick={() => setAll(true)}>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M7 11l5-5 5 5M7 17l5-5 5 5" />
          </svg>
          <span>{t(COLLAPSE_ALL)}</span>
        </button>
      </div>

      <nav className="navscroll nav" id="nav" aria-label={t(NAV_LABEL)}>
        {groups.map((g) => {
          // The prototype keeps a collapsed group collapsed and shows a dot when it holds the
          // current page. This also force-expands it, so the current page stays reachable.
          const isClosed = Boolean(collapsed[g.id]) && g.id !== activeGroupId;
          const holdsCurrent = g.id === activeGroupId;
          return (
            <div key={g.id} className={`group${isClosed ? ' closed' : ''}`}>
              <button
                type="button"
                className="gh"
                aria-expanded={!isClosed}
                aria-controls={`grp-${g.id}`}
                onClick={() => toggle(g.id)}
              >
                <span>{t(g.title)}</span>
                {isClosed && holdsCurrent ? (
                  <span className="curdot" aria-label={t(CURRENT_PAGE)} />
                ) : null}
                <span className="rule" />
                <Chevron />
              </button>
              <div className="items" id={`grp-${g.id}`} hidden={isClosed}>
                {g.items.map((i) => (
                  <NavItemLink key={i.id} item={i} />
                ))}
              </div>
            </div>
          );
        })}
      </nav>

      <div className="railfoot">
        <span id="ver">{t(VERSION)}</span>
        <HealthStatus />
      </div>
    </aside>
  );
}

const WAITING_FOR_YOU = { en: 'waiting for you', zh: '待你审批' } as const;

function NavItemLink({ item }: { readonly item: NavItem }) {
  const t = useT();
  return (
    <NavLink
      to={item.route}
      title={t(item.title)}
      end
      className={({ isActive }) =>
        [isActive ? 'on' : '', item.scope === 'res' ? 'planned' : ''].filter(Boolean).join(' ')
      }
    >
      <Icon name={item.icon} />
      <span>{t(item.title)}</span>
      {item.scope === 'res' ? <span className="tag">{t(PLANNED)}</span> : null}
      {item.id === 'approvals' ? <PendingBadge /> : null}
    </NavLink>
  );
}

/** How many requests wait for this person to decide. Quiet when there are none. */
function PendingBadge() {
  const t = useT();
  const { data } = useQuery({
    queryKey: ['approval-counts'],
    queryFn: approvalCounts,
    // The menu is always on screen; a request made while someone works should show up.
    refetchInterval: 60_000,
  });
  const n = data?.pendingForMe ?? 0;
  if (n === 0) return null;
  return (
    <b className="tag" aria-label={`${n} ${t(WAITING_FOR_YOU)}`}>
      {n}
    </b>
  );
}
