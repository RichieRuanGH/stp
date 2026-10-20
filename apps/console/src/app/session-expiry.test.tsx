import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { api } from '../api/http';
import { installFakeApi, signedInAs } from '../test/fake-api';
import { AuthProvider } from './auth-state';
import { LangProvider } from './lang-state';
import { RequireAuth } from './RequireAuth';

/**
 * A session that ends while the console is open.
 *
 * `iam.security_policy` closes an idle session after 15 minutes, so this is not an edge case —
 * it is what happens to every operator who steps away from their desk. What they saw before this
 * existed was the deposits page claiming the API was not connected, with an empty table under
 * it: nothing about signing in, and nothing that got better by reloading, because the guard only
 * asked `/auth/me` once when the app first mounted.
 */
function mount() {
  const router = createMemoryRouter(
    [
      { path: '/login', element: <p>login screen</p> },
      {
        path: '/deposits',
        element: (
          <RequireAuth>
            <div>
              <p>deposits page</p>
              <button
                type="button"
                onClick={() => {
                  void api.get('/api/v1/deposits').catch(() => undefined);
                }}
              >
                load
              </button>
            </div>
          </RequireAuth>
        ),
      },
    ],
    { initialEntries: ['/deposits'] },
  );
  return render(
    <LangProvider>
      <AuthProvider>
        <RouterProvider router={router} />
      </AuthProvider>
    </LangProvider>,
  );
}

describe('a session that expires while the console is open', () => {
  it('sends the operator to the login page instead of showing an empty console', async () => {
    installFakeApi(signedInAs());
    mount();
    expect(await screen.findByText('deposits page')).toBeInTheDocument();

    // The session ends on the server's clock. The next request is the first the console hears
    // of it, and `/auth/me` is not asked again — so the 401 on a data call has to be enough.
    installFakeApi({
      ...signedInAs(),
      'GET /api/v1/deposits': {
        status: 401,
        body: { code: 'NOT_SIGNED_IN', message: 'Please sign in.' },
      },
    });
    await userEvent.click(screen.getByRole('button', { name: 'load' }));

    expect(await screen.findByText('login screen')).toBeInTheDocument();
    expect(screen.queryByText('deposits page')).not.toBeInTheDocument();
  });

  it('keeps the operator where they are when the refusal is about permission, not the session', async () => {
    // A 403 means the session is fine and this particular thing is not allowed. Throwing them
    // out to the login page would lose the page they were working on for no reason.
    installFakeApi(signedInAs());
    mount();
    expect(await screen.findByText('deposits page')).toBeInTheDocument();

    installFakeApi({
      ...signedInAs(),
      'GET /api/v1/deposits': {
        status: 403,
        body: { code: 'PERMISSION_DENIED', message: 'Not allowed.' },
      },
    });
    await userEvent.click(screen.getByRole('button', { name: 'load' }));

    expect(screen.getByText('deposits page')).toBeInTheDocument();
    expect(screen.queryByText('login screen')).not.toBeInTheDocument();
  });
});
