import { NAV_ITEMS } from '@stp/shared';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { installFakeApi, signedInAs } from '../test/fake-api';
import { AppShellProviders } from './providers';
import { makeRoutes } from './router';

/**
 * The session now comes from the API, so these tests start against one that says a session
 * exists. It arrives asynchronously — `RequireAuth` renders nothing until `/auth/me` answers —
 * which is why every case below waits for something on the page rather than reading it
 * synchronously.
 */
beforeEach(() => {
  installFakeApi(signedInAs());
});

function mountAt(path: string) {
  const router = createMemoryRouter(makeRoutes(), { initialEntries: [path] });
  return render(
    <AppShellProviders>
      <RouterProvider router={router} />
    </AppShellProviders>,
  );
}

/** Resolves once the guard has let the route through. */
const shell = () => screen.findByRole('navigation', { name: /Main navigation/ });

afterEach(() => {
  window.localStorage.clear();
});

describe('router', () => {
  it('resolves every route in the navigation inventory', async () => {
    // An admin view so the administration routes are reachable from the rail too.
    window.localStorage.setItem('stp-role-view', 'admin');
    for (const item of NAV_ITEMS) {
      const { unmount } = mountAt(item.route);
      await shell();
      expect(
        screen.queryByTestId('not-found'),
        `${item.route} fell through to not-found`,
      ).toBeNull();
      unmount();
    }
  });

  it('redirects the root to the deposits page', async () => {
    mountAt('/');
    expect(await screen.findByRole('heading', { level: 1 })).toHaveTextContent(
      'Deposit transactions',
    );
  });

  // Review Focus 4.
  it('renders a cold deep-link to a nested route without its parent being visited', async () => {
    mountAt('/deposits/waiting');
    expect(await screen.findByRole('heading', { level: 1 })).toHaveTextContent('Waiting Confirm');
    expect(screen.queryByTestId('not-found')).toBeNull();
  });

  it('shows a not-found page for an unknown path, inside the shell', async () => {
    mountAt('/does-not-exist');
    expect(await screen.findByTestId('not-found')).toBeInTheDocument();
    // The rail is still there, so the user can navigate out instead of hitting Back.
    // Queried by landmark, not brand text: "STP Console" legitimately appears twice on this
    // route — once as the rail brand and once as the top bar's title fallback.
    expect(screen.getByRole('navigation', { name: /Main navigation/ })).toBeInTheDocument();
  });

  it('ignores an unrecognised query string rather than failing to render', async () => {
    mountAt('/customers/whitelist?tab=nonsense&page=-4');
    expect(await screen.findByRole('heading', { level: 1 })).toHaveTextContent('Whitelist');
    expect(screen.queryByTestId('not-found')).toBeNull();
  });

  it('renders a detail route whose id matches nothing, without crashing', async () => {
    mountAt('/deposits?selected=DP-000000-0000');
    await shell();
    expect(screen.queryByTestId('not-found')).toBeNull();
  });

  it('offers a way back from not-found', async () => {
    mountAt('/nope');
    await screen.findByTestId('not-found');
    // Scoped to the not-found panel: the rail also carries a Deposit transactions link, so
    // an unscoped query matches both and proves nothing about this page.
    const panel = screen.getByTestId('not-found');
    expect(
      within(panel).getByRole('link', { name: /Deposit transactions|入金交易/ }),
    ).toHaveAttribute('href', '/deposits');
  });

  it('does not treat a trailing slash as an unknown route', async () => {
    // Review Focus 4: a pasted URL often carries a trailing slash.
    mountAt('/deposits/');
    await shell();
    expect(screen.queryByTestId('not-found')).toBeNull();
  });

  it('has a real page for every item marked inSprint', async () => {
    // Guards the PAGES map: a new inSprint nav entry with no page would otherwise render
    // nothing at all, and `PageStub` is gone now that all five are built.
    window.localStorage.setItem('stp-role-view', 'admin');
    for (const item of NAV_ITEMS.filter((i) => i.inSprint)) {
      const { unmount } = mountAt(item.route);
      await shell();
      expect(screen.queryByTestId('page-stub'), `${item.id} still a stub`).toBeNull();
      expect(screen.queryByTestId('not-found'), `${item.id} fell through`).toBeNull();
      // A real page renders something inside main beyond the shell chrome.
      expect(screen.getByRole('main').textContent?.length ?? 0).toBeGreaterThan(0);
      unmount();
    }
  });

  // Review finding (Important 3): a cold deep link or a reload lost the page after sign-in.
  it('returns to the requested page, query string included, after signing in', async () => {
    const user = userEvent.setup();
    installFakeApi({ ...signedInAs(), 'GET /api/v1/auth/me': { status: 401, body: {} } });
    const router = createMemoryRouter(makeRoutes(), {
      initialEntries: ['/customers/whitelist?tab=crypto'],
    });
    render(
      <AppShellProviders>
        <RouterProvider router={router} />
      </AppShellProviders>,
    );
    await user.type(await screen.findByLabelText(/Email \/ username/), 'lena');
    await user.type(screen.getByLabelText(/Password/), 'a-password');
    await user.click(screen.getByRole('button', { name: /Sign in/ }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/customers/whitelist'));
    expect(router.state.location.search).toBe('?tab=crypto');
  });

  it('goes to the system chooser after signing in when no page was requested', async () => {
    const user = userEvent.setup();
    installFakeApi({ ...signedInAs(), 'GET /api/v1/auth/me': { status: 401, body: {} } });
    const router = createMemoryRouter(makeRoutes(), { initialEntries: ['/login'] });
    render(
      <AppShellProviders>
        <RouterProvider router={router} />
      </AppShellProviders>,
    );
    await user.type(await screen.findByLabelText(/Email \/ username/), 'lena');
    await user.type(screen.getByLabelText(/Password/), 'a-password');
    await user.click(screen.getByRole('button', { name: /Sign in/ }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/choose'));
  });

  it('redirects an unauthenticated visit to the login page', async () => {
    // Against an API that says there is no session, which is what the guard is for.
    installFakeApi();
    const router = createMemoryRouter(makeRoutes(), { initialEntries: ['/deposits'] });
    render(
      <AppShellProviders>
        <RouterProvider router={router} />
      </AppShellProviders>,
    );
    expect(await screen.findByRole('button', { name: /Sign in/ })).toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: /Main navigation/ })).toBeNull();
  });
});
