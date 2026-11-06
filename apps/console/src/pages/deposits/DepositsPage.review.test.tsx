import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as customersApi from '../../api/customers';
import * as depositsApi from '../../api/deposits';
import type { Customer, Deposit } from '../../api/types';
import { AuthProvider } from '../../app/auth-state';
import { LangProvider } from '../../app/lang-state';
import { CustomersPage } from '../customers/CustomersPage';
import { DepositsPage } from './DepositsPage';

/** Findings from the final review (2026-10-06): each test failed before its fix. */
function mount(ui: React.ReactNode, route: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[route]}>
        <LangProvider>
          <AuthProvider>{ui}</AuthProvider>
        </LangProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const deposit: Deposit = {
  txnId: '01a11950-524f-7fe3-ae73-29a973429c6e',
  // What the operator typed, and what the "Transaction no" column shows.
  providerTxnId: 'DP-1',
  receivedAt: '2026-10-06T03:02:41Z',
  occurredAt: '2026-10-06T02:40:00Z',
  channel: 'MANUAL',
  kind: 'FIAT',
  asset: 'AUD',
  grossAmount: '12400.00',
  fee: null,
  senderDisplay: '062-000 10482231',
  reference: null,
  network: null,
  txHashDisplay: null,
  enteredBy: null,
  note: null,
  customerName: null,
  customerId: null,
  rooRooTransactionId: null,
  status: 'WAITING_CONFIRM',
  waitingReason: 'NO_CUSTOMER_MATCH',
  ageMinutes: 7,
};
const customer: Customer = {
  customerId: 'C-1',
  name: 'Okafor Digital',
  balances: [],
  ledgerProvider: null,
  ledgerCptyOrg: null,
  ledgerCptyAccount: null,
  status: 'ACTIVE',
  note: null,
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe('wiring list — review findings', () => {
  // Important 6: the pager said "No deposits yet." however many rows there were.
  it('shows the row count in the deposit pager when there are rows', async () => {
    vi.spyOn(depositsApi, 'listDeposits').mockResolvedValue({
      rows: [deposit],
      total: 1,
      wired: true,
    });
    mount(<DepositsPage />, '/deposits');
    expect(await screen.findByText('DP-1')).toBeInTheDocument();
    expect(screen.queryByText('No deposits yet.')).toBeNull();
    expect(screen.getByText(/^1 \/ 1/)).toBeInTheDocument();
  });

  it('shows the row count in the customer pager when there are rows', async () => {
    vi.spyOn(customersApi, 'listCustomers').mockResolvedValue({
      rows: [customer],
      total: 1,
      wired: true,
    });
    mount(<CustomersPage />, '/customers');
    expect(await screen.findByText('Okafor Digital')).toBeInTheDocument();
    expect(screen.queryByText('No customers yet.', { selector: '.pager span' })).toBeNull();
  });

  // Important 6: the reason filter ran in the browser over one page of results.
  it('sends the Waiting Confirm reason to the API instead of filtering one page locally', async () => {
    const spy = vi
      .spyOn(depositsApi, 'listDeposits')
      .mockResolvedValue({ rows: [], total: 0, wired: true });
    mount(<DepositsPage />, '/deposits?stage=WAITING_CONFIRM&reason=NO_CUSTOMER_MATCH');
    await waitFor(() => expect(spy).toHaveBeenCalled());
    expect(spy.mock.calls.at(-1)?.[0]).toMatchObject({
      status: 'WAITING_CONFIRM',
      reason: 'NO_CUSTOMER_MATCH',
    });
  });
});
