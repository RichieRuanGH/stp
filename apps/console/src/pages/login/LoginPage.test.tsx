import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { AuthProvider } from '../../app/auth-state';
import { LangProvider } from '../../app/lang-state';
import { LoginPage } from './LoginPage';

function mount() {
  return render(
    <MemoryRouter initialEntries={['/login']}>
      <LangProvider>
        <AuthProvider>
          <LoginPage />
        </AuthProvider>
      </LangProvider>
    </MemoryRouter>,
  );
}

describe('LoginPage', () => {
  it('shows the STP Console brand, not the old system name', () => {
    mount();
    expect(screen.getByText('STP Console')).toBeInTheDocument();
    expect(screen.queryByText(/Deposit Middleware/i)).not.toBeInTheDocument();
  });

  it('asks for a username and a password', () => {
    mount();
    expect(screen.getByLabelText(/Username/)).toBeInTheDocument();
    expect(screen.getByLabelText(/Password/)).toHaveAttribute('type', 'password');
  });

  it('states plainly that it does not authenticate yet', () => {
    // Nobody should mistake this for a working login wall, least of all during a demo.
    mount();
    expect(screen.getByRole('note')).toHaveTextContent(/does not verify/);
  });

  it('requires both fields before submitting', async () => {
    const user = userEvent.setup();
    mount();
    await user.click(screen.getByRole('button', { name: /Sign in/ }));
    expect((await screen.findAllByRole('alert')).length).toBeGreaterThanOrEqual(1);
  });

  it('rejects a username of only whitespace', async () => {
    const user = userEvent.setup();
    mount();
    await user.type(screen.getByLabelText(/Username/), '   ');
    await user.type(screen.getByLabelText(/Password/), 'whatever');
    await user.click(screen.getByRole('button', { name: /Sign in/ }));
    expect((await screen.findAllByRole('alert')).length).toBeGreaterThanOrEqual(1);
  });

  it('offers the language toggle, so the first screen is already bilingual', async () => {
    const user = userEvent.setup();
    mount();
    await user.click(screen.getByRole('button', { name: '中文' }));
    expect(screen.getByLabelText(/用户名/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /登录/ })).toBeInTheDocument();
    // The old "this screen does not verify credentials" notice is gone: it stopped being true.
    expect(screen.queryByRole('note')).toBeNull();
  });

  it('does not expose a password reset or sign-up path that does not exist', () => {
    // An affordance that leads nowhere is worse than its absence: SSO and TOTP are both
    // explicitly deferred (decisions.md section 6).
    mount();
    expect(screen.queryByRole('link', { name: /forgot|reset|sign up|register/i })).toBeNull();
  });
});
