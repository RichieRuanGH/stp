import { useEffect, useState } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import { NavRail } from './NavRail';
import { safeStorage } from './safe-storage';
import { TopBar } from './TopBar';

/**
 * The shell, with the prototype's exact structure (console-prototype.html:370-390):
 *
 *   div.app > aside.rail + div.work > header.topbar + main.main
 *
 * Class names are the prototype's, unchanged, so styles/prototype.css applies as-is.
 * `railOpen` drives the prototype's narrow-screen menu (`.rail.open`, prototype CSS @900px).
 */
const RAIL_KEY = 'stp-rail-folded';

export function AppShell() {
  const [railOpen, setRailOpen] = useState(false);
  // Folded to icons, on wide screens. Remembered, so it stays how the operator left it.
  const [folded, setFolded] = useState(() => safeStorage.get(RAIL_KEY) === '1');
  const toggleFolded = () =>
    setFolded((v) => {
      safeStorage.set(RAIL_KEY, v ? '0' : '1');
      return !v;
    });
  const { pathname } = useLocation();

  // The prototype closes the rail on every navigation (render() -> rail.classList.remove).
  useEffect(() => {
    setRailOpen(false);
  }, [pathname]);

  return (
    <div className={`app${folded ? ' folded' : ''}`}>
      <NavRail open={railOpen} collapsed={folded} onToggleRail={toggleFolded} />
      <div className="work">
        <TopBar onMenu={() => setRailOpen((v) => !v)} />
        <main className="main" id="main">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
