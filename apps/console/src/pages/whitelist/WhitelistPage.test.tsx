import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WhitelistEntry } from '../../api/types';
import { AuthProvider } from '../../app/auth-state';
import { LangProvider } from '../../app/lang-state';
import { WhitelistForm } from './WhitelistForm';
import { WhitelistPage } from './WhitelistPage';

function mount(route = '/customers/whitelist') {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[route]}>
        <LangProvider>
          <AuthProvider>
            <WhitelistPage />
          </AuthProvider>
        </LangProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const wrap = (ui: ReactNode) => render(<LangProvider>{ui}</LangProvider>);

/** Shared with the page-level guard below and the form test further down. */
const PROMISES_APPROVAL = /approval|approves|second operator/i;

const existing: WhitelistEntry = {
  entryId: 'W-19',
  customerId: 'C-10392',
  customerName: 'Harbour Lane Capital',
  label: 'Test entry',
  currency: 'AUD',
  entryType: 'BANK',
  institutionCode: '062000',
  accountNumber: '10482231',
  accountName: 'Harbour Lane Capital',
  address: null,
  network: null,
  tag: null,
  status: 'ACTIVE',
  note: null,
};

/** The options the page hands the form, now that the customer API is wired. */
const CUSTOMERS = [
  { id: '0199e0c1-0000-7000-8000-000000000001', name: 'Harbour Lane Capital' },
  { id: '0199e0c1-0000-7000-8000-000000000002', name: 'Northwind Logistics Ltd' },
] as const;

afterEach(() => {
  window.localStorage.clear();
});

describe('WhitelistPage', () => {
  // Markup follows the prototype's renderWhitelist (console-prototype.html:1065-1086).
  it('renders the page lead from the prototype', async () => {
    mount();
    expect(
      await screen.findByText(
        /Bank accounts and wallet addresses that identify which customer sent a deposit/,
      ),
    ).toBeInTheDocument();
  });

  it('does not promise approval anywhere on the page', async () => {
    const { container } = mount();
    await screen.findByRole('table');
    expect(container.textContent).not.toMatch(PROMISES_APPROVAL);
  });

  it('offers All, Bank and Crypto tabs', async () => {
    mount();
    expect(await screen.findByRole('tab', { name: /All entries/ })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    expect(screen.getByRole('tab', { name: /Bank accounts/ })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Crypto addresses/ })).toBeInTheDocument();
  });

  it('renders the prototype columns, led by Label and Currency', async () => {
    // customer.whitelist_entry has label and currency NOT NULL; the prototype table leads
    // with them.
    mount();
    for (const h of ['Label', 'Customer', 'Type', 'Currency', 'Account or address', 'Status']) {
      expect(
        await screen.findByRole('columnheader', { name: h }),
        `missing ${h}`,
      ).toBeInTheDocument();
    }
  });

  it('offers no account-format filter: there is one shape of account now', async () => {
    const user = userEvent.setup();
    mount();
    await user.click(await screen.findByRole('tab', { name: /Bank accounts/ }));
    expect(screen.queryByRole('combobox', { name: /Account format/ })).toBeNull();
  });

  // An unrecognised tab value must fall back, not blank the page.
  it('falls back to All entries for an unrecognised tab parameter', async () => {
    mount('/customers/whitelist?tab=nonsense');
    expect(await screen.findByRole('tab', { name: /All entries/ })).toHaveAttribute(
      'aria-selected',
      'true',
    );
  });

  it('shows the real empty state, and never claims the API is unconnected', async () => {
    // The whitelist reaches `apps/api` now. See components/ListNotice for why the old note was
    // a lie whenever a request was in flight or had failed.
    mount();
    expect(
      await screen.findByRole('cell', { name: /No whitelist entries yet/ }),
    ).toBeInTheDocument();
    expect(screen.queryByText(/not connected/)).toBeNull();
  });

  it('renders in Chinese', async () => {
    window.localStorage.setItem('stp-lang', 'zh');
    mount();
    expect(await screen.findByText(/用于识别入金客户的银行账户和钱包地址/)).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /银行账户/ })).toBeInTheDocument();
  });
});

describe('WhitelistForm', () => {
  it('asks a new bank entry for an institution code and an account number', () => {
    wrap(<WhitelistForm customers={CUSTOMERS} mode="create" onSubmit={() => {}} />);
    expect(screen.getByLabelText(/Institution code/)).toBeInTheDocument();
    expect(screen.getByLabelText(/Account number/)).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: /Account format/ })).toBeNull();
  });

  it('swaps to address and network for a crypto entry', async () => {
    const user = userEvent.setup();
    wrap(<WhitelistForm customers={CUSTOMERS} mode="create" onSubmit={() => {}} />);
    await user.click(screen.getByRole('radio', { name: /Crypto address/ }));
    expect(screen.queryByLabelText(/Institution code/)).not.toBeInTheDocument();
    expect(screen.getByLabelText(/Address/)).toBeInTheDocument();
    expect(screen.getByLabelText(/Network/)).toBeInTheDocument();
  });

  // The rule most easily broken. CLAUDE.md: "Frozen fields are never offered as edits."
  it('renders entry type and account as read-only text when editing', () => {
    const { container } = wrap(
      <WhitelistForm customers={CUSTOMERS} mode="edit" entry={existing} onSubmit={() => {}} />,
    );
    expect(screen.getByText('062000')).toBeInTheDocument();
    expect(screen.getByText('10482231')).toBeInTheDocument();
    expect(screen.getByText('BANK')).toBeInTheDocument();
    expect(container.querySelector('select#entryType')).toBeNull();
    expect(container.querySelector('input#af-institution')).toBeNull();
    expect(container.querySelector('input#af-account')).toBeNull();
  });

  it('offers no disabled control for a frozen field either', () => {
    // A disabled input still presents itself as a field you would edit, and it is one prop
    // away from being editable. decisions.md §4 says the only way to change these is to
    // disable the entry and add a new one.
    const { container } = wrap(
      <WhitelistForm customers={CUSTOMERS} mode="edit" entry={existing} onSubmit={() => {}} />,
    );
    for (const el of container.querySelectorAll('input, select, textarea')) {
      expect(el.getAttribute('id')).not.toBe('af-institution');
      expect(el.getAttribute('id')).not.toBe('af-account');
      expect(el.getAttribute('id')).not.toBe('entryType');
    }
    // And no radio group for the entry type on an edit form.
    expect(container.querySelectorAll('input[type="radio"]')).toHaveLength(0);
  });

  it('explains how to change each frozen field', () => {
    wrap(<WhitelistForm customers={CUSTOMERS} mode="edit" entry={existing} onSubmit={() => {}} />);
    // Every frozen field carries the explanation — entry type, customer, asset, institution code
    // and account number. A single note at the top of the form would leave the reader guessing
    // which field it covers.
    expect(screen.getAllByText(/disable this entry and add a new one/i)).toHaveLength(5);
  });

  /**
   * `iam.approval_policy` seeds WHITELIST_CREATE and WHITELIST_UPDATE as LOG_ONLY: dual
   * approval is a later sprint. A whitelist entry decides which customer a deposit is
   * credited to, so promising a second pair of eyes that does not exist is the most expensive
   * false promise on this screen.
   */
  it('tells the operator the change is logged, not sent for approval', () => {
    wrap(<WhitelistForm customers={CUSTOMERS} mode="create" onSubmit={() => {}} />);
    expect(screen.getByText(/recorded in the audit log/)).toBeInTheDocument();
    expect(screen.queryByText(PROMISES_APPROVAL)).toBeNull();
  });

  it('checks the account the way the database will, before the request is sent', async () => {
    const onSubmit = vi.fn();
    const user = userEvent.setup();
    wrap(<WhitelistForm customers={CUSTOMERS} mode="create" onSubmit={onSubmit} />);
    await user.type(screen.getByLabelText(/Institution code/), '12');
    await user.type(screen.getByLabelText(/Account number/), '123');
    await user.click(screen.getByRole('button', { name: /Save/ }));
    expect(await screen.findByText('Use 3 to 11 letters or digits')).toBeInTheDocument();
    expect(screen.getByText('Use 4 to 34 letters or digits')).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('never displays a match key it computed itself', () => {
    // decisions.md §4: match keys are built only by the database.
    const { container } = wrap(
      <WhitelistForm customers={CUSTOMERS} mode="edit" entry={existing} onSubmit={() => {}} />,
    );
    expect(container.textContent).not.toMatch(/FIAT\||CRYPTO\|/);
  });
});

/**
 * The fields the form was missing, and the one that was the wrong kind of control.
 *
 * `customer.whitelist_entry.label` and `.currency` are both NOT NULL, and
 * `CreateWhitelistEntryDto` requires both with `@MinLength(1)`. The form collected neither, so
 * wiring it to the API as it stood would have refused every entry an operator tried to save —
 * with a validation error naming fields that were not on their screen.
 */
describe('WhitelistForm: the fields the API requires', () => {
  it('asks for a label, because the list is unreadable without one', async () => {
    wrap(<WhitelistForm customers={CUSTOMERS} mode="create" onSubmit={() => {}} />);
    expect(screen.getByLabelText(/Label/)).toBeInTheDocument();
  });

  it('asks for at least one asset, one entry being made for each', async () => {
    wrap(<WhitelistForm customers={CUSTOMERS} mode="create" onSubmit={() => {}} />);
    expect(screen.getByLabelText('Assets 1')).toBeInTheDocument();
  });

  it('refuses to submit a crypto entry with no label', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    wrap(<WhitelistForm customers={CUSTOMERS} mode="create" onSubmit={onSubmit} />);

    await user.click(screen.getByRole('radio', { name: /Crypto address/ }));
    await user.selectOptions(screen.getByLabelText(/Customer/), CUSTOMERS[0].id);
    await user.type(screen.getByLabelText('Assets 1'), 'USDT_ERC20');
    await user.type(screen.getByLabelText(/^Address/), '0xabc');
    await user.type(screen.getByLabelText(/Network/), 'ethereum');
    await user.click(screen.getByRole('button', { name: /Save/ }));

    expect(onSubmit).not.toHaveBeenCalled();
    expect(await screen.findByText(/Label is required/)).toBeInTheDocument();
  });

  it('refuses to submit with no asset', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    wrap(<WhitelistForm customers={CUSTOMERS} mode="create" onSubmit={onSubmit} />);

    await user.click(screen.getByRole('radio', { name: /Crypto address/ }));
    await user.selectOptions(screen.getByLabelText(/Customer/), CUSTOMERS[0].id);
    await user.type(screen.getByLabelText(/Label/), 'Treasury wallet');
    await user.type(screen.getByLabelText(/^Address/), '0xabc');
    await user.type(screen.getByLabelText(/Network/), 'ethereum');
    await user.click(screen.getByRole('button', { name: /Save/ }));

    expect(onSubmit).not.toHaveBeenCalled();
    expect(await screen.findByText(/Give at least one asset/)).toBeInTheDocument();
  });

  /**
   * The customer was a free-text input, and the API takes `@IsUUID()`.
   *
   * An operator typing "Harbour Lane Capital" — the only identifier they know — got a 400 about
   * a malformed UUID. Worse, typing a plausible-looking id would silently attach the account to
   * whichever customer owns it, and this entry is what decides where a deposit is credited.
   */
  it('offers the customer as a picker rather than a box to type an id into', async () => {
    wrap(<WhitelistForm customers={CUSTOMERS} mode="create" onSubmit={() => {}} />);
    const field = screen.getByLabelText(/Customer/);
    expect(field.tagName).toBe('SELECT');
    expect(screen.getByRole('option', { name: 'Harbour Lane Capital' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Northwind Logistics Ltd' })).toBeInTheDocument();
  });

  it('submits the chosen customer id, not the name shown', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    wrap(<WhitelistForm customers={CUSTOMERS} mode="create" onSubmit={onSubmit} />);

    await user.click(screen.getByRole('radio', { name: /Crypto address/ }));
    await user.selectOptions(screen.getByLabelText(/Customer/), CUSTOMERS[1].id);
    await user.type(screen.getByLabelText(/Label/), 'Treasury wallet');
    await user.type(screen.getByLabelText('Assets 1'), 'USDT_ERC20');
    await user.type(screen.getByLabelText(/^Address/), '0xabc');
    await user.type(screen.getByLabelText(/Network/), 'ethereum');
    await user.click(screen.getByRole('button', { name: /Save/ }));

    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        customerId: CUSTOMERS[1].id,
        entryType: 'CRYPTO',
        label: 'Treasury wallet',
        currencies: ['USDT_ERC20'],
      }),
    );
  });
});
