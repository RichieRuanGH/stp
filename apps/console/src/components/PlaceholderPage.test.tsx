import { NAV_ITEMS, navItemByRoute } from '@stp/shared';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { LangProvider, useLang } from '../app/lang-state';
import { PlaceholderPage } from './PlaceholderPage';

function itemFor(route: string) {
  const item = navItemByRoute(route);
  if (!item) throw new Error(`no nav item for ${route}`);
  return item;
}

function mount(route: string) {
  return render(
    <LangProvider>
      <PlaceholderPage item={itemFor(route)} />
    </LangProvider>,
  );
}

/** Lets a test flip the language from inside the provider, the way the top bar does. */
function LangToggle() {
  const { setLang } = useLang();
  return (
    <button type="button" onClick={() => setLang('zh')}>
      to-zh
    </button>
  );
}

afterEach(() => {
  window.localStorage.clear();
});

describe('PlaceholderPage', () => {
  it('renders the purpose and every part from the inventory', () => {
    mount('/exchange/orders');
    expect(
      screen.getByText(/Fiat to crypto and crypto to fiat conversions executed by the platform/),
    ).toBeInTheDocument();
    expect(screen.getByText('Order list and fills')).toBeInTheDocument();
    expect(screen.getByText('Settlement status per leg')).toBeInTheDocument();
  });

  it('uses the prototype headings', () => {
    mount('/exchange/orders');
    expect(screen.getByText('What this page will contain')).toBeInTheDocument();
    expect(screen.getByText('Scope')).toBeInTheDocument();
    expect(screen.getByText('Who can use it')).toBeInTheDocument();
  });

  it('shows the Reserved badge and note for a reserved page', () => {
    mount('/exchange/orders');
    expect(screen.getByText('Reserved')).toBeInTheDocument();
    expect(
      screen.getByText(/Space kept in the navigation\. Designed in a later phase\./),
    ).toBeInTheDocument();
  });

  it('shows the Current scope badge and note for a page this sprint skips', () => {
    mount('/admin/audit');
    expect(screen.getByText('Current scope')).toBeInTheDocument();
    expect(
      screen.getByText(/Built in the next step, in the same style as Deposit transactions\./),
    ).toBeInTheDocument();
  });

  it('shows the permission line from the inventory', () => {
    mount('/admin/secrets');
    expect(screen.getByText('Admin only. Never shows secret values')).toBeInTheDocument();
  });

  it('renders in Chinese when the language is 中文', async () => {
    const user = userEvent.setup();
    render(
      <LangProvider>
        <LangToggle />
        <PlaceholderPage item={itemFor('/exchange/orders')} />
      </LangProvider>,
    );
    await user.click(screen.getByRole('button', { name: 'to-zh' }));
    expect(screen.getByText('订单列表和成交')).toBeInTheDocument();
    expect(screen.getByText('页面将包含')).toBeInTheDocument();
    expect(screen.getByText('预留')).toBeInTheDocument();
  });

  it('renders every one of the fourteen placeholders without a missing-copy gap', () => {
    const placeholders = NAV_ITEMS.filter((i) => !i.inSprint);
    expect(placeholders).toHaveLength(14);
    for (const item of placeholders) {
      const { unmount } = render(
        <LangProvider>
          <PlaceholderPage item={item} />
        </LangProvider>,
      );
      expect(screen.getByText('Scope'), `${item.id} did not render`).toBeInTheDocument();
      // Every placeholder must show its purpose and at least one part, or the page is an
      // empty card that tells an operator nothing.
      expect(screen.getByRole('list'), `${item.id} has no parts list`).toBeInTheDocument();
      unmount();
    }
  });
});
