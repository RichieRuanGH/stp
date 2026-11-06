import { NAV } from '@stp/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LangProvider } from './lang-state';
import { NavRail } from './NavRail';

// The menu follows the signed-in user's role, which comes from the session.
let roles: string[] = ['OPERATOR'];
vi.mock('./auth-state', () => ({ useAuth: () => ({ roles }) }));

function mount(route = '/deposits') {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={[route]}>
        <LangProvider>
          <NavRail />
        </LangProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  roles = ['OPERATOR'];
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

describe('NavRail', () => {
  it('shows the STP Console brand', () => {
    mount();
    // decisions.md §1 forbids branding the UI "Deposit Middleware".
    expect(screen.getByText('STP Console')).toBeInTheDocument();
    expect(screen.queryByText(/Deposit Middleware/i)).not.toBeInTheDocument();
  });

  it('renders every group an operator can see', () => {
    mount();
    const visible = NAV.filter((g) => g.items.some((i) => i.roles.includes('operator')));
    for (const g of visible) {
      expect(screen.getByRole('button', { name: new RegExp(g.title.en) })).toBeInTheDocument();
    }
  });

  it('renders a link per visible item, pointing at its route', () => {
    mount();
    expect(screen.getByRole('link', { name: /Deposit transactions/ })).toHaveAttribute(
      'href',
      '/deposits',
    );
    expect(screen.getByRole('link', { name: /Deposit manual entry/ })).toHaveAttribute(
      'href',
      '/deposits/manual',
    );
    expect(screen.getByRole('link', { name: /Withdrawal transactions/ })).toHaveAttribute(
      'href',
      '/withdrawals',
    );
  });

  it('marks the active route with aria-current', () => {
    mount('/deposits/waiting');
    expect(screen.getByRole('link', { name: /Waiting Confirm/ })).toHaveAttribute(
      'aria-current',
      'page',
    );
    expect(screen.getByRole('link', { name: /Deposit transactions/ })).not.toHaveAttribute(
      'aria-current',
    );
  });

  it('tags reserved items as planned', () => {
    mount();
    const fx = screen.getByRole('link', { name: /Exchange orders/ });
    expect(within(fx).getByText('Planned')).toBeInTheDocument();
    // A page that is built is not tagged.
    const wd = screen.getByRole('link', { name: /Withdrawal transactions/ });
    expect(within(wd).queryByText('Planned')).not.toBeInTheDocument();
  });

  it('collapses a group, hides its items, and persists the collapse', async () => {
    const user = userEvent.setup();
    mount('/customers');
    const header = screen.getByRole('button', { name: /Transactions/ });
    expect(header).toHaveAttribute('aria-expanded', 'true');

    await user.click(header);
    expect(header).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('link', { name: /Withdrawal transactions/ })).not.toBeInTheDocument();
    expect(JSON.parse(window.localStorage.getItem('stp-nav-collapsed') ?? '{}')).toEqual({
      txn: true,
    });
  });

  it('restores collapsed groups on mount', () => {
    window.localStorage.setItem('stp-nav-collapsed', JSON.stringify({ txn: true }));
    mount('/customers');
    expect(screen.getByRole('button', { name: /Transactions/ })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
  });

  it('never collapses the group holding the active route away from view', () => {
    // The prototype shows a dot on a collapsed group that holds the current page. The link
    // must still be reachable, so the active group is force-expanded on mount.
    window.localStorage.setItem('stp-nav-collapsed', JSON.stringify({ txn: true }));
    mount('/deposits');
    expect(screen.getByRole('link', { name: /Deposit transactions/ })).toBeInTheDocument();
  });

  // Review Focus 1.
  it('renders with all groups expanded when localStorage throws', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('SecurityError');
      },
      setItem: () => undefined,
    });
    mount();
    expect(screen.getByRole('button', { name: /Transactions/ })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
  });

  it('survives corrupt collapse JSON instead of failing to render', () => {
    window.localStorage.setItem('stp-nav-collapsed', 'not json');
    mount();
    expect(screen.getByText('STP Console')).toBeInTheDocument();
  });

  it('hides administration from an operator', () => {
    roles = ['OPERATOR'];
    mount();
    expect(screen.queryByRole('link', { name: /Audit log/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Administration/ })).not.toBeInTheDocument();
  });

  it('shows administration to an admin', () => {
    roles = ['ADMIN'];
    mount();
    expect(screen.getByRole('link', { name: /Audit log/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Administration/ })).toBeInTheDocument();
  });

  it('drops a group entirely when the role can see none of its items', () => {
    roles = ['VIEWER'];
    mount();
    // A viewer sees no Approvals item (operator/admin only), so the group must not render
    // as an empty expandable header.
    expect(screen.queryByRole('button', { name: /Approvals/ })).not.toBeInTheDocument();
  });

  // Review Focus 3: a long Chinese label must be clamped inside the 252px rail rather than
  // widening it. The clamp is a stylesheet rule on the label span, so the testable
  // invariant is that every label has its own span to clamp.
  it('wraps every nav label in its own span so the stylesheet can clamp it', () => {
    window.localStorage.setItem('stp-lang', 'zh');
    mount();
    const links = screen.getAllByRole('link');
    expect(links.length).toBeGreaterThan(0);
    for (const link of links) {
      const label = link.querySelector('span');
      expect(label, `${link.getAttribute('href')} has no label span`).not.toBeNull();
      expect(label?.textContent?.length ?? 0).toBeGreaterThan(0);
    }
  });

  it('renders Chinese labels when the language is 中文', () => {
    window.localStorage.setItem('stp-lang', 'zh');
    mount();
    expect(screen.getByRole('button', { name: /交易/ })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /入金交易/ })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /入金手工录入/ })).toBeInTheDocument();
  });
});
