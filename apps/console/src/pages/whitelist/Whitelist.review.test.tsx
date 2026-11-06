import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../api/errors';
import type { WhitelistEntry } from '../../api/types';
import * as customersApi from '../../api/customers';
import * as whitelistApi from '../../api/whitelist';
import { AuthProvider } from '../../app/auth-state';
import { LangProvider } from '../../app/lang-state';
import { CustomersPage } from '../customers/CustomersPage';
import { WhitelistForm } from './WhitelistForm';
import { WhitelistPage } from './WhitelistPage';

/** Findings from the final review (2026-10-06): each test failed before its fix. */
const qc = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });
function mount(ui: React.ReactNode, route = '/customers/whitelist') {
  return render(
    <QueryClientProvider client={qc()}>
      <MemoryRouter initialEntries={[route]}>
        <LangProvider>
          <AuthProvider>{ui}</AuthProvider>
        </LangProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const base = {
  customerId: 'C-1',
  customerName: 'Harbour Lane Capital',
  institutionCode: null,
  accountNumber: null,
  accountName: null,
  address: null,
  network: null,
  tag: null,
  balances: [],
  status: 'ACTIVE',
  note: null,
} as const;
const bankEntry: WhitelistEntry = {
  ...base,
  entryId: 'W-1',
  label: 'CBA operating account',
  currency: 'AUD',
  entryType: 'BANK',
  institutionCode: '062000',
  accountNumber: '10482231',
  accountName: null,
};
const cryptoEntry: WhitelistEntry = {
  ...base,
  entryId: 'W-2',
  label: 'Treasury TRON wallet',
  currency: 'USDT_TRX',
  entryType: 'CRYPTO',
  address: 'TJk3eW9sNdL4cR7bX2mH5gA8vF1tYzpQ8v',
  network: 'TRON',
};

/** The options the page hands the form, now that the customer API is wired. */
const CUSTOMERS = [
  { id: '0199e0c1-0000-7000-8000-000000000001', name: 'Harbour Lane Capital' },
] as const;

afterEach(() => {
  vi.restoreAllMocks();
  window.localStorage.clear();
});

describe('whitelist and customers — review findings', () => {
  // The Bank tab shows bank accounts only and All shows both: the kind is the API's filter, not
  // something the page applies to the rows it holds.
  it('shows crypto entries again once the Bank tab is left', async () => {
    vi.spyOn(whitelistApi, 'listWhitelist').mockImplementation(async ({ kind }) => ({
      rows:
        kind === 'BANK'
          ? [bankEntry]
          : kind === 'CRYPTO'
            ? [cryptoEntry]
            : [bankEntry, cryptoEntry],
      total: 2,
      wired: true,
    }));
    const user = userEvent.setup();
    mount(<WhitelistPage />);
    await user.click(await screen.findByRole('tab', { name: /Bank accounts/ }));
    expect(await screen.findByText('CBA operating account')).toBeInTheDocument();
    expect(screen.queryByText('Treasury TRON wallet')).toBeNull();
    await user.click(screen.getByRole('tab', { name: /All entries/ }));
    expect(await screen.findByText('Treasury TRON wallet')).toBeInTheDocument();
    expect(screen.getByText('CBA operating account')).toBeInTheDocument();
  });

  /**
   * Important 4, now that saving reaches the API: a REFUSED save must keep the panel open.
   *
   * The original finding was a drawer that closed as though the save had worked. The same
   * mistake with a real endpoint is worse — it would throw away everything the operator typed
   * in order to show them an error about it, and this form is long.
   */
  it('keeps the whitelist panel open when the API refuses the save', async () => {
    // The picker is only as good as the customers endpoint: with no customers there is nothing
    // to choose, and no entry can be created at all. That is the correct behaviour — an entry
    // must belong to a customer — so the test supplies one.
    vi.spyOn(customersApi, 'listCustomers').mockResolvedValue({
      rows: [
        {
          customerId: CUSTOMERS[0].id,
          name: CUSTOMERS[0].name,
          ledgerProvider: null,
          ledgerCptyOrg: null,
          ledgerCptyAccount: null,
          balances: [],
          status: 'ACTIVE',
          note: null,
        },
      ],
      total: 1,
      wired: true,
    });
    // Nobody else uses the account, so the save goes straight to the API, which refuses it.
    vi.spyOn(whitelistApi, 'checkWhitelistAccount').mockResolvedValue([]);
    vi.spyOn(whitelistApi, 'createWhitelistEntry').mockRejectedValue(
      new ApiError(409, 'DUPLICATE_WHITELIST_ENTRY', 'Another active entry uses this account.'),
    );
    const user = userEvent.setup();
    mount(<WhitelistPage />);
    await user.click(await screen.findByRole('button', { name: /Add entry/ }));
    const dialog = screen.getByRole('dialog');
    await user.selectOptions(within(dialog).getByLabelText(/Customer/), CUSTOMERS[0].id);
    await user.type(within(dialog).getByLabelText(/Label/), 'CBA operating account');
    await user.type(within(dialog).getByLabelText('Assets 1'), 'AUD');
    await user.type(within(dialog).getByLabelText(/Institution code/), '062-000');
    await user.type(within(dialog).getByLabelText(/Account number/), '10482231');
    await user.click(within(dialog).getByRole('button', { name: /Save/ }));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      /Another active entry uses this account/,
    );
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    // Still there: the operator's work is not thrown away to report an error about it.
    expect(within(dialog).getByLabelText(/Account number/)).toHaveValue('10482231');
  });

  it('requires the institution code and the account number for a bank entry', async () => {
    const onSubmit = vi.fn();
    const user = userEvent.setup();
    render(
      <LangProvider>
        <WhitelistForm customers={CUSTOMERS} mode="create" onSubmit={onSubmit} />
      </LangProvider>,
    );
    await user.selectOptions(screen.getByLabelText(/Customer/), CUSTOMERS[0].id);
    await user.type(screen.getByLabelText(/Label/), 'CBA operating account');
    await user.type(screen.getByLabelText('Assets 1'), 'AUD');
    await user.click(screen.getByRole('button', { name: /Save/ }));
    expect(await screen.findByText('Institution code is required')).toBeInTheDocument();
    expect(screen.getByText('Account number is required')).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('submits the entry type and the account as typed', async () => {
    const onSubmit = vi.fn();
    const user = userEvent.setup();
    render(
      <LangProvider>
        <WhitelistForm customers={CUSTOMERS} mode="create" onSubmit={onSubmit} />
      </LangProvider>,
    );
    await user.selectOptions(screen.getByLabelText(/Customer/), CUSTOMERS[0].id);
    await user.type(screen.getByLabelText(/Label/), 'CBA operating account');
    await user.type(screen.getByLabelText('Assets 1'), 'AUD');
    await user.type(screen.getByLabelText(/Institution code/), '062-000');
    await user.type(screen.getByLabelText(/Account number/), '10482231');
    await user.click(screen.getByRole('button', { name: /Save/ }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledOnce());
    expect(onSubmit.mock.calls[0]?.[0]).toMatchObject({
      entryType: 'BANK',
      institutionCode: '062-000',
      accountNumber: '10482231',
      customerId: CUSTOMERS[0].id,
      label: 'CBA operating account',
      currencies: ['AUD'],
    });
  });

  // Important 2 (whitelist half): account messages stayed English in 中文.
  it('shows whitelist account messages in Chinese', async () => {
    window.localStorage.setItem('stp-lang', 'zh');
    const user = userEvent.setup();
    render(
      <LangProvider>
        <WhitelistForm customers={CUSTOMERS} mode="create" onSubmit={() => {}} />
      </LangProvider>,
    );
    await user.selectOptions(screen.getByLabelText(/客户/), CUSTOMERS[0].id);
    await user.type(screen.getByLabelText(/标签/), 'CBA 运营账户');
    await user.type(screen.getByLabelText('资产 1'), 'AUD');
    await user.type(screen.getByLabelText(/机构号/), '12');
    await user.type(screen.getByLabelText(/^账号/), '123');
    await user.click(screen.getByRole('button', { name: /保存/ }));
    expect(await screen.findByText('请使用 3 到 11 位字母或数字')).toBeInTheDocument();
  });

  /** The customers half of Important 4, now that saving reaches the API. */
  it('keeps the customer panel open when the API refuses the save', async () => {
    vi.spyOn(customersApi, 'createCustomer').mockRejectedValue(
      new ApiError(409, 'DUPLICATE_LEDGER', 'Another customer already uses this RooRooEx account.'),
    );
    const user = userEvent.setup();
    mount(<CustomersPage />, '/customers');
    await user.click(await screen.findByRole('button', { name: /New customer/ }));
    const dialog = screen.getByRole('dialog');
    await user.type(within(dialog).getByLabelText(/Customer name/), 'Okafor Digital');
    await user.type(within(dialog).getByLabelText(/Provider/), 'INTDIGI11');
    await user.type(within(dialog).getByLabelText(/Customer organisation/), 'ROOROO');
    await user.type(within(dialog).getByLabelText(/Legal entity/), 'LE1');
    await user.click(within(dialog).getByRole('button', { name: /Save/ }));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      /Another customer already uses this RooRooEx account/,
    );
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  /**
   * The other half of the same finding: a save that WORKED must close the panel.
   *
   * A panel left open after a successful save invites a second click, and the second attempt is
   * refused as a duplicate — so the operator is told their save failed when it succeeded.
   */
  it('closes the customer panel once the save goes through', async () => {
    vi.spyOn(customersApi, 'createCustomer').mockResolvedValue({
      customerId: 'c-new',
      name: 'Okafor Digital',
      ledgerProvider: null,
      ledgerCptyOrg: null,
      ledgerCptyAccount: null,
      balances: [],
      status: 'ACTIVE',
      note: null,
    });
    const user = userEvent.setup();
    mount(<CustomersPage />, '/customers');
    await user.click(await screen.findByRole('button', { name: /New customer/ }));
    const dialog = screen.getByRole('dialog');
    await user.type(within(dialog).getByLabelText(/Customer name/), 'Okafor Digital');
    await user.type(within(dialog).getByLabelText(/Provider/), 'INTDIGI11');
    await user.type(within(dialog).getByLabelText(/Customer organisation/), 'ROOROO');
    await user.type(within(dialog).getByLabelText(/Legal entity/), 'LE1');
    await user.click(within(dialog).getByRole('button', { name: /Save/ }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });
});
