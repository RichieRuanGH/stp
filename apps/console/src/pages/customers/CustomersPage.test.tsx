import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from '../../app/auth-state';
import { LangProvider } from '../../app/lang-state';
import { CustomerForm } from './CustomerForm';
import { CustomersPage } from './CustomersPage';

function mount() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={['/customers']}>
        <LangProvider>
          <AuthProvider>
            <CustomersPage />
          </AuthProvider>
        </LangProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const wrap = (ui: ReactNode) => render(<LangProvider>{ui}</LangProvider>);

afterEach(() => {
  window.localStorage.clear();
});

describe('CustomersPage', () => {
  // Markup follows the prototype's renderCustomers (console-prototype.html:895-917).
  it('renders the page lead from the prototype', async () => {
    mount();
    expect(
      await screen.findByText(
        /Customers that deposits can be credited to. Each is one legal entity on RooRooEx/,
      ),
    ).toBeInTheDocument();
  });

  it('does not promise approval anywhere on the page', async () => {
    const { container } = mount();
    await screen.findByRole('table');
    expect(container.textContent).not.toMatch(/approval|approves|second operator/i);
  });

  it('renders the prototype columns', async () => {
    mount();
    for (const h of [
      'Customer',
      'Customer organisation',
      'Legal entity (account)',
      'Status',
      'Whitelist',
      'Deposits, 30 days',
      'Last deposit',
      'Last changed',
    ]) {
      expect(
        await screen.findByRole('columnheader', { name: h }),
        `missing ${h}`,
      ).toBeInTheDocument();
    }
  });

  it('filters by status with tabs, and offers search', async () => {
    mount();
    const tabs = await screen.findAllByRole('tab');
    // No "Awaiting approval" tab: a pending customer is a state the database cannot hold, and a
    // tab that always counts zero teaches the operator that the filter is broken. "Deleted" is
    // there since a closed customer is turned into one after its retention days: those are in no
    // other list, so this is the only place to see them.
    expect(tabs.map((x) => x.textContent?.replace(/\d+$/, ''))).toEqual([
      'All',
      'Active',
      'Suspended',
      'Closed',
      'Deleted',
    ]);
    expect(screen.getByRole('searchbox')).toBeInTheDocument();
  });

  it('shows the real empty state, and never claims the API is unconnected', async () => {
    // Customers reach `apps/api` now, so the only honest reason this list is empty is that
    // there are no customers. See components/ListNotice for why the old note was a lie.
    mount();
    expect(await screen.findByRole('cell', { name: /No customers yet/ })).toBeInTheDocument();
    expect(screen.queryByText(/not connected/)).toBeNull();
  });

  it('opens the create panel from the page header', async () => {
    const user = userEvent.setup();
    mount();
    await user.click(await screen.findByRole('button', { name: /New customer/ }));
    expect(screen.getByRole('dialog', { name: /New customer/ })).toBeInTheDocument();
  });

  it('renders in Chinese', async () => {
    window.localStorage.setItem('stp-lang', 'zh');
    mount();
    expect(
      await screen.findByText(/可入账的客户。每个客户是 RooRooEx 上的一个法人实体/),
    ).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: '客户组织' })).toBeInTheDocument();
  });
});

describe('CustomerForm', () => {
  it('asks for a name, the three parts of the ledger and one free-text note', () => {
    wrap(<CustomerForm mode="create" onSubmit={() => {}} />);
    expect(screen.getByLabelText(/Customer name/)).toBeInTheDocument();
    expect(screen.getByLabelText(/Provider/)).toBeInTheDocument();
    expect(screen.getByLabelText(/Customer organisation/)).toBeInTheDocument();
    expect(screen.getByLabelText(/Legal entity/)).toBeInTheDocument();
    expect(screen.getByLabelText(/Note/)).toBeInTheDocument();
  });

  it('offers exactly one note field, per decisions.md section 5', () => {
    // "Customer has one extra free-text field: note." Not two, not a tag list.
    const { container } = wrap(<CustomerForm mode="create" onSubmit={() => {}} />);
    expect(container.querySelectorAll('textarea')).toHaveLength(1);
  });

  it('requires a name', async () => {
    // Asserts the name's own message, not "some alert exists": an empty form now reports two
    // required fields, and a test that counted alerts would pass on either one.
    const onSubmit = vi.fn();
    const user = userEvent.setup();
    wrap(<CustomerForm mode="create" onSubmit={onSubmit} />);
    await user.click(screen.getByRole('button', { name: /Save/ }));
    expect(onSubmit).not.toHaveBeenCalled();
    expect(await screen.findByText('Customer name is required')).toBeInTheDocument();
  });

  /**
   * Dual approval is a later sprint. `iam.approval_policy` seeds CUSTOMER_CREATE and
   * CUSTOMER_UPDATE as LOG_ONLY, so a change saves straight away and the only record is the
   * audit log. Telling the operator a second person will review it would be a false promise:
   * they would hand over a half-checked record expecting someone to catch the rest.
   */
  it('tells the operator the change is logged, not sent for approval', () => {
    wrap(<CustomerForm mode="create" onSubmit={() => {}} />);
    expect(screen.getByText(/recorded in the audit log/)).toBeInTheDocument();
    expect(screen.queryByText(/approval|approves|second operator/)).toBeNull();
  });

  it('shows the customer id as read-only text when editing', () => {
    const { container } = wrap(
      <CustomerForm
        mode="edit"
        customer={{
          customerId: 'C-10392',
          name: 'Harbour Lane Capital',
          ledgerProvider: null,
          ledgerCptyOrg: null,
          ledgerCptyAccount: null,
          balances: [],
          status: 'ACTIVE',
          note: null,
        }}
        onSubmit={() => {}}
      />,
    );
    expect(screen.getByText('C-10392')).toBeInTheDocument();
    expect(container.querySelector('input#customerId')).toBeNull();
  });

  it('trims the name and keeps an empty note as null', async () => {
    const onSubmit = vi.fn();
    const user = userEvent.setup();
    wrap(<CustomerForm mode="create" onSubmit={onSubmit} />);
    await user.type(screen.getByLabelText(/Customer name/), '  Okafor Digital  ');
    await user.type(screen.getByLabelText(/Provider/), '  INTDIGI11  ');
    await user.type(screen.getByLabelText(/Customer organisation/), 'ROOROO');
    await user.type(screen.getByLabelText(/Legal entity/), 'LE1');
    await user.click(screen.getByRole('button', { name: /Save/ }));
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'Okafor Digital',
        note: null,
        ledgerProvider: 'INTDIGI11',
        ledgerCptyOrg: 'ROOROO',
        ledgerCptyAccount: 'LE1',
      }),
    );
  });

  /**
   * `CreateCustomerDto` requires all three, and the API's reason is the one that matters: a
   * customer with nowhere to credit cannot be matched, so one created without them is a customer
   * that silently never works. (The provider is pre-filled with our own organisation, so a test
   * that gives none sees all three fail.)
   */
  it('refuses to submit without a RooRooEx account, because a customer must be creditable', async () => {
    const onSubmit = vi.fn();
    const user = userEvent.setup();
    wrap(<CustomerForm mode="create" onSubmit={onSubmit} />);

    await user.type(screen.getByLabelText(/Customer name/), 'Okafor Digital');
    await user.click(screen.getByRole('button', { name: /Save/ }));

    expect(onSubmit).not.toHaveBeenCalled();
    expect((await screen.findAllByText(/Use 1 to 64 letters/)).length).toBe(3);
  });

  it('explains the three fields in the words of the account: provider, organisation, legal entity', () => {
    wrap(<CustomerForm mode="create" onSubmit={() => {}} />);
    expect(
      screen.getByText(/The organisation that provides the exchange service, i\.e\. us/),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/One organisation can have several legal entities/),
    ).toBeInTheDocument();
    expect(screen.getByText(/The finest level/)).toBeInTheDocument();
    // Required, and not described as something to come back to.
    expect(screen.queryByText(/optional/i)).toBeNull();
  });

  it('fills in our own organisation as the provider of a new customer', async () => {
    const onSubmit = vi.fn();
    const user = userEvent.setup();
    wrap(<CustomerForm mode="create" defaultProvider="INTDIGI11" onSubmit={onSubmit} />);

    expect(screen.getByLabelText(/Provider/)).toHaveValue('INTDIGI11');
    await user.type(screen.getByLabelText(/Customer name/), 'Okafor Digital');
    await user.type(screen.getByLabelText(/Customer organisation/), 'OKAFOR');
    await user.type(screen.getByLabelText(/Legal entity/), 'OKAFOR_LE1');
    await user.click(screen.getByRole('button', { name: /Save/ }));

    expect(onSubmit).toHaveBeenCalledWith({
      name: 'Okafor Digital',
      ledgerProvider: 'INTDIGI11',
      ledgerCptyOrg: 'OKAFOR',
      ledgerCptyAccount: 'OKAFOR_LE1',
      note: null,
    });
  });

  it("keeps an existing customer's own provider rather than the default", () => {
    wrap(
      <CustomerForm
        mode="edit"
        defaultProvider="SOMEONE_ELSE"
        customer={{
          customerId: 'C-1',
          name: 'Okafor Digital',
          ledgerProvider: 'INTDIGI11',
          ledgerCptyOrg: 'OKAFOR',
          ledgerCptyAccount: 'LE1',
          balances: [],
          status: 'ACTIVE',
          note: null,
        }}
        onSubmit={() => {}}
      />,
    );
    expect(screen.getByLabelText(/Provider/)).toHaveValue('INTDIGI11');
  });

  it('prefills the form when editing', () => {
    wrap(
      <CustomerForm
        mode="edit"
        customer={{
          customerId: 'C-10392',
          name: 'Harbour Lane Capital',
          ledgerProvider: 'INTDIGI11',
          ledgerCptyOrg: 'ROOROO',
          ledgerCptyAccount: 'HLC01',
          balances: [],
          status: 'ACTIVE',
          note: 'Treasury desk',
        }}
        onSubmit={() => {}}
      />,
    );
    expect(screen.getByLabelText(/Customer name/)).toHaveValue('Harbour Lane Capital');
    expect(screen.getByLabelText(/Legal entity/)).toHaveValue('HLC01');
    expect(screen.getByLabelText(/Note/)).toHaveValue('Treasury desk');
  });
});
