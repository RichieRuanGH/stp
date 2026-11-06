import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LangProvider } from './lang-state';
import { ThemeProvider } from './theme-state';
import { TopBar } from './TopBar';

// Who is signed in comes from the session, not from anything on this page.
const signOut = vi.fn(() => Promise.resolve());
let session: { user: { displayName: string } | null; roles: string[]; signOut: typeof signOut } = {
  user: { displayName: 'Richie Ruan' },
  roles: ['ADMIN'],
  signOut,
};
vi.mock('./auth-state', () => ({ useAuth: () => session }));

function mount(route = '/deposits', onMenu?: () => void) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={[route]}>
        <LangProvider>
          <ThemeProvider>
            <TopBar onMenu={onMenu} />
          </ThemeProvider>
        </LangProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  session = { user: { displayName: 'Richie Ruan' }, roles: ['ADMIN'], signOut };
  window.localStorage.clear();
  document.documentElement.removeAttribute('data-theme');
});

describe('TopBar', () => {
  // The prototype's top bar carries breadcrumbs (group / page); the page title itself lives
  // in each page's .pagehead.
  it('shows group and page as breadcrumbs from the navigation inventory', () => {
    const { container } = mount('/deposits/waiting');
    const crumbs = container.querySelector('#crumbs');
    expect(crumbs).toHaveTextContent('Transactions');
    expect(crumbs?.querySelector('b')).toHaveTextContent('Waiting Confirm');
  });

  it('falls back to the brand for a route outside the inventory', () => {
    const { container } = mount('/choose');
    expect(container.querySelector('#crumbs')).toHaveTextContent('STP Console');
  });

  it('translates the breadcrumbs when the language changes', async () => {
    const user = userEvent.setup();
    const { container } = mount('/deposits/waiting');
    await user.click(screen.getByRole('button', { name: '中文' }));
    expect(container.querySelector('#crumbs')).toHaveTextContent('交易');
    expect(container.querySelector('#crumbs b')).toHaveTextContent('待确认');
  });

  it('marks the active language and persists the choice', async () => {
    const user = userEvent.setup();
    mount();
    expect(screen.getByRole('button', { name: 'EN' })).toHaveAttribute('aria-pressed', 'true');
    await user.click(screen.getByRole('button', { name: '中文' }));
    expect(screen.getByRole('button', { name: '中文' })).toHaveAttribute('aria-pressed', 'true');
    expect(window.localStorage.getItem('stp-lang')).toBe('zh');
  });

  it('disables the search box, because there is no data to search this phase', () => {
    mount();
    expect(screen.getByRole('searchbox')).toBeDisabled();
  });

  it('cycles the theme with the ◐ button and reflects it on the document element', async () => {
    const user = userEvent.setup();
    mount();
    await user.click(screen.getByRole('button', { name: /theme/i }));
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    await user.click(screen.getByRole('button', { name: /theme/i }));
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    await user.click(screen.getByRole('button', { name: /theme/i }));
    expect(document.documentElement.hasAttribute('data-theme')).toBe(false);
  });

  it('shows the signed-in user and their role, and offers nothing to switch', () => {
    mount();
    expect(screen.getByText('Richie Ruan · Admin')).toBeInTheDocument();
    expect(screen.getByText('RR')).toBeInTheDocument();
    // Display only: it is not a button, so there is no seat to swap to.
    expect(screen.queryByRole('button', { name: /Richie Ruan/ })).toBeNull();
  });

  it('signs out when the Sign out button is pressed', async () => {
    const user = userEvent.setup();
    mount();
    await user.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(signOut).toHaveBeenCalledOnce();
  });

  it('shows an operator as an operator', () => {
    session = { user: { displayName: 'Lena Cho' }, roles: ['OPERATOR'], signOut };
    mount();
    expect(screen.getByText('Lena Cho · Operator')).toBeInTheDocument();
  });

  it('shows no user chip when nobody is signed in', () => {
    session = { user: null, roles: [], signOut };
    mount();
    expect(document.querySelector('#whoName')).toBeNull();
  });

  it('opens the navigation from the menu button on narrow screens', async () => {
    const onMenu = vi.fn();
    const user = userEvent.setup();
    mount('/deposits', onMenu);
    await user.click(screen.getByRole('button', { name: /Open navigation/ }));
    expect(onMenu).toHaveBeenCalledOnce();
  });
});
