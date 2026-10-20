import { render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { installFakeApi, signedInAs } from '../test/fake-api';
import { AuthProvider } from './auth-state';
import { LangProvider } from './lang-state';
import { RequireAuth } from './RequireAuth';

function mount(path: string) {
  const router = createMemoryRouter(
    [
      { path: '/login', element: <p>login screen</p> },
      {
        path: '/guarded',
        element: (
          <RequireAuth>
            <p>secret</p>
          </RequireAuth>
        ),
      },
    ],
    { initialEntries: [path] },
  );
  return render(
    <LangProvider>
      <AuthProvider>
        <RouterProvider router={router} />
      </AuthProvider>
    </LangProvider>,
  );
}

describe('RequireAuth', () => {
  it('sends an unauthenticated visit to the login page', async () => {
    mount('/guarded');
    expect(await screen.findByText('login screen')).toBeInTheDocument();
    expect(screen.queryByText('secret')).not.toBeInTheDocument();
  });

  it('shows nothing at all until the API has answered', async () => {
    /**
     * The session is an HttpOnly cookie, so whether one exists is only known once `/auth/me`
     * answers. Rendering the login page in the meantime would flash it in front of a
     * signed-in operator on every reload — and worse, a guard that rendered the page while
     * still loading would show the console to someone who turns out to be signed out.
     */
    mount('/guarded');
    expect(screen.queryByText('login screen')).not.toBeInTheDocument();
    expect(screen.queryByText('secret')).not.toBeInTheDocument();
    await screen.findByText('login screen');
  });

  it('lets a signed-in visitor through', async () => {
    installFakeApi(signedInAs());
    mount('/guarded');
    expect(await screen.findByText('secret')).toBeInTheDocument();
  });
});
