import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RooRooConnection } from '../../api/rooroo';
import { AuthProvider } from '../../app/auth-state';
import { LangProvider } from '../../app/lang-state';
import { installFakeApi, signedInAs } from '../../test/fake-api';
import { RooRooConnectionPage } from './RooRooConnectionPage';

/**
 * The RooRooEx connection page, against a stand-in API.
 *
 * What the page promises, and these check: a secret that is set is never shown (there is nothing
 * to show), its input exists only while one is being typed, a save sends only what was typed, and
 * the typed secrets are gone afterwards.
 */
const PASSWORD = 'Sup3r-secret-broker-password';
const SEED = 'JBSWY3DPEHPK3PXP';

const NOT_SET: RooRooConnection = {
  configured: false,
  baseUrl: null,
  loginOrg: null,
  username: null,
  passwordSet: false,
  passwordChangedAt: null,
  totpSecretSet: false,
  totpSecretChangedAt: null,
  enabled: false,
  updatedAt: null,
  updatedBy: null,
  mode: 'http',
  secretKeyConfigured: true,
};
const SET: RooRooConnection = {
  ...NOT_SET,
  configured: true,
  baseUrl: 'https://uat.fxinside.net/fxi',
  loginOrg: 'INTDIGI11',
  username: 'robot',
  passwordSet: true,
  passwordChangedAt: '2026-10-13T10:00:00.000Z',
  totpSecretSet: true,
  totpSecretChangedAt: '2026-10-13T10:00:00.000Z',
  updatedAt: '2026-10-13T10:00:00.000Z',
  updatedBy: 'Mia (dev admin)',
};

function mount(permissions: readonly string[], connection: RooRooConnection) {
  installFakeApi({
    ...signedInAs('mia', permissions),
    'GET /api/v1/rooroo-ex/connection': { body: connection },
  });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={['/admin/rooroo']}>
        <LangProvider>
          <AuthProvider>
            <RooRooConnectionPage />
          </AuthProvider>
        </LangProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

/** The body of the PUT the page sent, or null. */
function sentBody(): Record<string, unknown> | null {
  const calls = (globalThis.fetch as unknown as ReturnType<typeof vi.fn>).mock.calls as [
    RequestInfo | URL,
    RequestInit | undefined,
  ][];
  const put = calls.find(([, init]) => init?.method === 'PUT');
  return put ? (JSON.parse(String(put[1]?.body)) as Record<string, unknown>) : null;
}

afterEach(() => {
  window.localStorage.clear();
});

describe('RooRooConnectionPage', () => {
  it('is for those who manage channels: anyone else gets a note and no form', async () => {
    mount(['DEPOSIT_VIEW'], SET);
    expect(await screen.findByText(/need the channel-management permission/)).toBeInTheDocument();
    expect(screen.queryByLabelText(/Base URL/)).toBeNull();
  });

  it('asks for the password and the seed the first time, and says what to prepare', async () => {
    mount(['CHANNEL_MANAGE'], NOT_SET);
    expect(await screen.findByText(/Not set up yet/)).toBeInTheDocument();
    expect(screen.getByText('What to prepare')).toBeInTheDocument();
    expect(screen.getByLabelText(/^Password/)).toHaveAttribute('type', 'password');
    expect(screen.getByLabelText(/^Authenticator seed/)).toBeInTheDocument();
  });

  it('shows a secret that is set as "Set", with no input and nothing to reveal', async () => {
    const { container } = mount(['CHANNEL_MANAGE'], SET);
    await screen.findByDisplayValue('INTDIGI11');

    expect(screen.queryByLabelText(/^Password/)).toBeNull();
    expect(screen.queryByLabelText(/^Authenticator seed/)).toBeNull();
    expect(screen.getAllByText(/^Set · last changed/)).toHaveLength(2);
    expect(container.querySelector('input[type="password"]')).toBeNull();
  });

  it('opens an input only on Change, lets the typed text be checked, and closes it on Cancel', async () => {
    const user = userEvent.setup();
    mount(['CHANNEL_MANAGE'], SET);
    await screen.findByDisplayValue('INTDIGI11');

    await user.click(screen.getAllByRole('button', { name: 'Change' })[0] as HTMLElement);
    const input = screen.getByLabelText(/^Password/);
    expect(input).toHaveAttribute('type', 'password');
    expect(input).toHaveValue('');

    await user.type(input, PASSWORD);
    await user.click(screen.getByRole('button', { name: 'Show what I typed' }));
    expect(screen.getByLabelText(/^Password/)).toHaveAttribute('type', 'text');

    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByLabelText(/^Password/)).toBeNull();
    expect(screen.getAllByText(/^Set · last changed/)).toHaveLength(2);
  });

  it('sends only what was typed: a save with no new secret sends none', async () => {
    const user = userEvent.setup();
    mount(['CHANNEL_MANAGE'], SET);
    await screen.findByDisplayValue('INTDIGI11');
    installFakeApi({
      ...signedInAs('mia', ['CHANNEL_MANAGE']),
      'GET /api/v1/rooroo-ex/connection': { body: SET },
      'PUT /api/v1/rooroo-ex/connection': { body: { ...SET, enabled: true } },
    });

    await user.click(screen.getByLabelText(/Switch the connection on/));
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(sentBody()).not.toBeNull());
    expect(sentBody()).toEqual({
      baseUrl: 'https://uat.fxinside.net/fxi',
      loginOrg: 'INTDIGI11',
      username: 'robot',
      enabled: true,
    });
  });

  it('saves a first connection with both secrets, then shows neither', async () => {
    const user = userEvent.setup();
    mount(['CHANNEL_MANAGE'], NOT_SET);
    await screen.findByText(/Not set up yet/);
    installFakeApi({
      ...signedInAs('mia', ['CHANNEL_MANAGE']),
      'GET /api/v1/rooroo-ex/connection': { body: NOT_SET },
      'PUT /api/v1/rooroo-ex/connection': { body: SET },
    });

    await user.type(screen.getByLabelText(/Base URL/), 'https://uat.fxinside.net/fxi');
    await user.type(screen.getByLabelText(/Login organisation/), 'INTDIGI11');
    await user.type(screen.getByLabelText(/^Username/), 'robot');
    await user.type(screen.getByLabelText(/^Password/), PASSWORD);
    await user.type(screen.getByLabelText(/^Authenticator seed/), SEED);
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(sentBody()).not.toBeNull());
    expect(sentBody()).toEqual({
      baseUrl: 'https://uat.fxinside.net/fxi',
      loginOrg: 'INTDIGI11',
      username: 'robot',
      enabled: false,
      password: PASSWORD,
      totpSecret: SEED,
    });

    // Saved: back to "Set", and the typed secrets are nowhere on the page.
    expect(await screen.findAllByText(/^Set · last changed/)).toHaveLength(2);
    expect(screen.queryByLabelText(/^Password/)).toBeNull();
    expect(document.body.innerHTML).not.toContain(PASSWORD);
    expect(document.body.innerHTML).not.toContain(SEED);
  });

  it('says why before sending when the seed or the address is wrong', async () => {
    const user = userEvent.setup();
    mount(['CHANNEL_MANAGE'], NOT_SET);
    await screen.findByText(/Not set up yet/);

    await user.type(screen.getByLabelText(/Base URL/), 'http://uat.fxinside.net/fxi/');
    await user.type(screen.getByLabelText(/^Password/), PASSWORD);
    await user.type(screen.getByLabelText(/^Authenticator seed/), 'not a seed!');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    expect(await screen.findByText(/https address with no trailing slash/)).toBeInTheDocument();
    expect(screen.getByText(/Enter the base32 seed/)).toBeInTheDocument();
    expect(sentBody()).toBeNull();
  });

  it('cannot save while the server has no key, and says so', async () => {
    mount(['CHANNEL_MANAGE'], { ...NOT_SET, secretKeyConfigured: false });
    expect(await screen.findByText(/no SECRET_BOX_KEY/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
  });

  it('warns that nothing reaches Integral in mock mode', async () => {
    mount(['CHANNEL_MANAGE'], { ...SET, mode: 'mock' });
    expect(await screen.findByText(/mock mode: nothing is sent to Integral/)).toBeInTheDocument();
  });

  describe('Test sign-in', () => {
    const TEST = 'POST /api/v1/rooroo-ex/connection/test-login';
    const withTest = (route: { status?: number; body?: unknown }) =>
      installFakeApi({
        ...signedInAs('mia', ['CHANNEL_MANAGE']),
        'GET /api/v1/rooroo-ex/connection': { body: SET },
        [TEST]: route,
      });

    it('cannot be used before the connection is saved', async () => {
      mount(['CHANNEL_MANAGE'], NOT_SET);
      await screen.findByText(/Not set up yet/);
      expect(screen.getByRole('button', { name: 'Test sign-in' })).toBeDisabled();
    });

    it('reports a successful sign-in with when the session expires, and no token', async () => {
      const user = userEvent.setup();
      mount(['CHANNEL_MANAGE'], SET);
      await screen.findByDisplayValue('INTDIGI11');
      withTest({
        body: { ok: true, reason: null, expiresAt: '2026-10-14T09:24:03.000Z', checkedAt: 'now' },
      });

      await user.click(screen.getByRole('button', { name: 'Test sign-in' }));

      expect(await screen.findByText(/Signed in to Integral/)).toBeInTheDocument();
      expect(screen.getByText(/stored encrypted and will be reused/)).toBeInTheDocument();
    });

    it("shows Integral's reason when the sign-in fails", async () => {
      const user = userEvent.setup();
      mount(['CHANNEL_MANAGE'], SET);
      await screen.findByDisplayValue('INTDIGI11');
      withTest({
        body: {
          ok: false,
          reason: 'sign-in step 2 (OTP) failed (HTTP 200, status ERROR, errorCode Bad.Otp)',
          expiresAt: null,
          checkedAt: 'now',
        },
      });

      await user.click(screen.getByRole('button', { name: 'Test sign-in' }));

      expect(await screen.findByText(/errorCode Bad\.Otp/)).toBeInTheDocument();
      expect(screen.queryByText(/Signed in to Integral/)).toBeNull();
    });
  });
});
