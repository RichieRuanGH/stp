import { NAV_ITEMS } from '@stp/shared';
import type { ReactNode } from 'react';
import { createBrowserRouter, Navigate, type RouteObject } from 'react-router-dom';
import { PlaceholderPage } from '../components/PlaceholderPage';
import { ChoosePage } from '../pages/choose/ChoosePage';
import { ApprovalsPage } from '../pages/approvals/ApprovalsPage';
import { CustomersPage } from '../pages/customers/CustomersPage';
import { DepositsPage } from '../pages/deposits/DepositsPage';
import { HistoryEventsPage } from '../pages/history-events/HistoryEventsPage';
import { LoginPage } from '../pages/login/LoginPage';
import { ManualEntryPage } from '../pages/manual/ManualEntryPage';
import { NotFoundPage } from '../pages/not-found/NotFoundPage';
import { ChangePasswordPage } from '../pages/password/ChangePasswordPage';
import { AccessPolicyPage } from '../pages/policy/AccessPolicyPage';
import { RiskPolicyPage } from '../pages/risk/RiskPolicyPage';
import { RolesPage } from '../pages/roles/RolesPage';
import { RooRooConnectionPage } from '../pages/rooroo/RooRooConnectionPage';
import { UsersPage } from '../pages/users/UsersPage';
import { WaitingConfirmPage } from '../pages/waiting/WaitingConfirmPage';
import { ZaiAccountsPage } from '../pages/zai/ZaiAccountsPage';
import { ZaiConfigPage } from '../pages/zai/ZaiConfigPage';
import { ZaiUsersPage } from '../pages/zai/ZaiUsersPage';
import { ZaiPlaygroundPage } from '../pages/zai-playground/ZaiPlaygroundPage';
import { WhitelistPage } from '../pages/whitelist/WhitelistPage';
import { WithdrawalEntryPage } from '../pages/withdrawals/WithdrawalEntryPage';
import { WithdrawalsPage } from '../pages/withdrawals/WithdrawalsPage';
import { AppShell } from './AppShell';
import { RequireAuth } from './RequireAuth';

/**
 * The real pages for `inSprint` navigation items, keyed by inventory id. All of them are
 * present, which is why `PageStub` no longer exists — the router test asserts no inSprint
 * item falls through.
 */
const PAGES: Readonly<Record<string, ReactNode>> = {
  deposits: <DepositsPage />,
  manual: <ManualEntryPage />,
  waiting: <WaitingConfirmPage />,
  customers: <CustomersPage />,
  whitelist: <WhitelistPage />,
  'history-events': <HistoryEventsPage />,
  'zai-config': <ZaiConfigPage />,
  'zai-users': <ZaiUsersPage />,
  'zai-accounts': <ZaiAccountsPage />,
  'zai-playground': <ZaiPlaygroundPage />,
  rooroo: <RooRooConnectionPage />,
  'risk-settings': <RiskPolicyPage />,
  'wd-manual': <WithdrawalEntryPage />,
  'wd-tx': <WithdrawalsPage />,
  approvals: <ApprovalsPage />,
  users: <UsersPage />,
  roles: <RolesPage />,
  policy: <AccessPolicyPage />,
};

/**
 * Route table, built from the navigation inventory so a page can never exist in the rail
 * without a route, or the reverse — the router test asserts exactly that.
 *
 * Exported as a function so tests mount the same table under MemoryRouter instead of
 * reconstructing an approximation, which is the version that misses wiring bugs.
 */
export function makeRoutes(): RouteObject[] {
  return [
    { path: '/login', element: <LoginPage /> },
    {
      path: '/change-password',
      element: (
        <RequireAuth>
          <ChangePasswordPage />
        </RequireAuth>
      ),
    },
    {
      // Outside AppShell on purpose: the chooser is the step BEFORE a system is picked, so
      // it has no navigation rail.
      path: '/choose',
      element: (
        <RequireAuth>
          <ChoosePage />
        </RequireAuth>
      ),
    },
    {
      path: '/',
      // The guard shapes the navigation flow — nothing reaches the console without passing
      // through the login page. It enforces no security; see RequireAuth.tsx.
      element: (
        <RequireAuth>
          <AppShell />
        </RequireAuth>
      ),
      children: [
        { index: true, element: <Navigate to="/deposits" replace /> },
        ...NAV_ITEMS.map((item) => ({
          // React Router wants paths without the leading slash inside a layout route.
          path: item.route.replace(/^\//, ''),
          // An `inSprint` item renders its real page; the others render their
          // plan card from the inventory copy.
          element: item.inSprint ? PAGES[item.id] : <PlaceholderPage item={item} />,
        })),
        { path: '*', element: <NotFoundPage /> },
      ],
    },
  ];
}

export const router = createBrowserRouter(makeRoutes());
