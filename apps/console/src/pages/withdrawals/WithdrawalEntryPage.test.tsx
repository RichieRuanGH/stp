import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../api/errors';
import type { BalanceFigures, EntrySession } from '../../api/types';
import { LangProvider } from '../../app/lang-state';
import { WithdrawalEntryPage } from './WithdrawalEntryPage';

const api = vi.hoisted(() => ({
  startEntrySession: vi.fn(),
  renewEntrySession: vi.fn(),
  refreshEntrySession: vi.fn(),
  endEntrySession: vi.fn(),
  listEntryLocks: vi.fn(),
  enterWithdrawal: vi.fn(),
  listCustomers: vi.fn(),
  approvalsRequired: vi.fn(),
}));

vi.mock('../../api/withdrawals', () => ({
  startEntrySession: api.startEntrySession,
  renewEntrySession: api.renewEntrySession,
  refreshEntrySession: api.refreshEntrySession,
  endEntrySession: api.endEntrySession,
  listEntryLocks: api.listEntryLocks,
  enterWithdrawal: api.enterWithdrawal,
}));
vi.mock('../../api/customers', () => ({ listCustomers: api.listCustomers }));
vi.mock('../../api/iam', async (original) => ({
  ...(await original<typeof import('../../api/iam')>()),
  approvalsRequired: api.approvalsRequired,
}));
vi.mock('../../api/deposits', () => ({
  newRooRooTransactionId: vi.fn(async () => 'EVT-1'),
  newIdempotencyKey: () => 'console-key-0001',
}));

const USD: BalanceFigures = {
  currency: 'USD',
  roorooBalance: '120',
  roorooAvailable: '100',
  reserved: '30',
  withdrawable: '70',
  asOf: '2026-11-05T01:00:00.000Z',
};

const SESSION: EntrySession = {
  sessionToken: 'tok-1',
  expiresAt: '2026-11-05T01:02:00.000Z',
  hardExpiresAt: '2026-11-05T01:10:00.000Z',
  figures: [USD],
};

const customer = (id: string, name: string, account: string | null = 'ACC') => ({
  customerId: id,
  name,
  ledgerProvider: 'P',
  ledgerCptyOrg: 'O',
  ledgerCptyAccount: account,
  status: 'ACTIVE',
  balances: [],
  note: null,
});

const STORED = {
  withdrawal: { withdrawalId: 'w-1', externalTransactionId: 'WD-1', status: 'PENDING' },
};

beforeEach(() => {
  for (const fn of Object.values(api)) fn.mockReset();
  api.listCustomers.mockResolvedValue({
    rows: [customer('c1', 'Alpha'), customer('c2', 'Bravo'), customer('c3', 'NoAccount', null)],
    total: 3,
    wired: true,
  });
  api.listEntryLocks.mockResolvedValue([]);
  api.approvalsRequired.mockResolvedValue({});
  api.startEntrySession.mockResolvedValue(SESSION);
  api.renewEntrySession.mockResolvedValue({ expiresAt: 'x', hardExpiresAt: 'y' });
  api.endEntrySession.mockResolvedValue(undefined);
});
afterEach(() => vi.useRealTimers());

function mount() {
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter>
        <LangProvider>
          <WithdrawalEntryPage />
        </LangProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

/** The customers load after the page does; wait for them before choosing. */
const pick = async (user: ReturnType<typeof userEvent.setup>, id = 'c1') => {
  await screen.findByRole('option', { name: id === 'c1' ? /Alpha/ : /Bravo/ });
  await user.selectOptions(screen.getByRole('combobox', { name: /Customer/ }), id);
};

const choose = async (user: ReturnType<typeof userEvent.setup>, id = 'c1') => {
  await pick(user, id);
  await screen.findByTestId('figures');
};

async function fill(user: ReturnType<typeof userEvent.setup>, amount: string) {
  await user.selectOptions(screen.getByLabelText(/^Currency/), 'USD');
  await user.type(screen.getByLabelText(/^Amount/), amount);
  await user.type(screen.getByRole('textbox', { name: /^Transaction ID/ }), 'WD-1');
}

describe('WithdrawalEntryPage', () => {
  it('starts a session on choosing a customer and shows available, held and withdrawable', async () => {
    const user = userEvent.setup();
    mount();
    await choose(user);
    expect(api.startEntrySession).toHaveBeenCalledWith('c1', false);
    const row = screen.getByRole('row', { name: /USD/ });
    expect(row).toHaveTextContent('100');
    expect(row).toHaveTextContent('30');
    expect(row).toHaveTextContent('70');
  });

  it('shows an error and a retry, and no form, when RooRooEx cannot be read', async () => {
    api.startEntrySession.mockRejectedValueOnce(
      new ApiError(503, 'BALANCE_UNAVAILABLE', 'The balance could not be read.'),
    );
    const user = userEvent.setup();
    mount();
    await pick(user);
    expect(await screen.findByText(/could not be read from RooRooEx/)).toBeInTheDocument();
    expect(screen.queryByLabelText(/^Amount/)).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await screen.findByTestId('figures');
  });

  it('greys out a customer someone else is entering for, and unlocks only after a confirmation', async () => {
    api.listEntryLocks.mockResolvedValue([
      {
        customerId: 'c2',
        heldByName: 'Lena',
        acquiredAt: '2026-11-05T01:00:00.000Z',
        renewedAt: '2026-11-05T01:01:00.000Z',
      },
    ]);
    const user = userEvent.setup();
    mount();
    const option = await screen.findByRole('option', { name: /Bravo.*Lena is entering/ });
    expect(option).toBeDisabled();
    expect(screen.getByRole('option', { name: /NoAccount.*no RooRooEx account/ })).toBeDisabled();

    await user.click(await screen.findByRole('button', { name: 'Unlock and enter' }));
    expect(api.startEntrySession).not.toHaveBeenCalled();
    expect(screen.getByRole('alertdialog')).toHaveTextContent(
      /Lena will no longer be able to save/,
    );
    await user.click(screen.getByRole('button', { name: 'Unlock and enter', hidden: false }));
    expect(api.startEntrySession).toHaveBeenCalledWith('c2', true);
  });

  it('disables Save and names the limit when the amount is more than can be withdrawn', async () => {
    const user = userEvent.setup();
    mount();
    await choose(user);
    await fill(user, '70.000000000000000001');
    expect(screen.getByText(/More than you can withdraw: 70 USD/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save withdrawal' })).toBeDisabled();
  });

  it('allows exactly the withdrawable amount', async () => {
    const user = userEvent.setup();
    mount();
    await choose(user);
    await fill(user, '70');
    expect(screen.getByRole('button', { name: 'Save withdrawal' })).toBeEnabled();
  });

  it('asks for confirmation naming the customer and the amount, and sends only on confirm', async () => {
    api.enterWithdrawal.mockResolvedValue(STORED);
    const user = userEvent.setup();
    mount();
    await choose(user);
    await fill(user, '25.5');
    await user.click(screen.getByRole('button', { name: 'Save withdrawal' }));

    expect(screen.getByRole('alertdialog')).toHaveTextContent('Debit 25.5 USD from Alpha');
    expect(api.enterWithdrawal).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Back' }));
    expect(api.enterWithdrawal).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Save withdrawal' }));
    await user.click(screen.getByRole('button', { name: 'Confirm and withdraw' }));
    await waitFor(() => expect(api.enterWithdrawal).toHaveBeenCalledTimes(1));
    expect(api.enterWithdrawal).toHaveBeenCalledWith(
      { customerId: 'c1', transactionId: 'WD-1', currency: 'USD', amount: '25.5' },
      'tok-1',
      'console-key-0001',
      undefined,
    );
  });

  it('clears the form after a save, says so, and does not release a lock the server already freed', async () => {
    api.enterWithdrawal.mockResolvedValue(STORED);
    const user = userEvent.setup();
    mount();
    await choose(user);
    await fill(user, '5');
    await user.click(screen.getByRole('button', { name: 'Save withdrawal' }));
    await user.click(screen.getByRole('button', { name: 'Confirm and withdraw' }));

    expect(await screen.findByText(/Withdrawal entered:/)).toBeInTheDocument();
    expect(screen.queryByLabelText(/^Amount/)).not.toBeInTheDocument();
    expect(api.endEntrySession).not.toHaveBeenCalled();
  });

  it('keeps what was typed but disables Save when the server says the lock was lost', async () => {
    api.enterWithdrawal.mockRejectedValue(new ApiError(409, 'ENTRY_LOCK_LOST', 'ended'));
    const user = userEvent.setup();
    mount();
    await choose(user);
    await fill(user, '5');
    await user.click(screen.getByRole('button', { name: 'Save withdrawal' }));
    await user.click(screen.getByRole('button', { name: 'Confirm and withdraw' }));

    expect(await screen.findByText(/Your entry for this customer has ended/)).toBeInTheDocument();
    expect(screen.getByLabelText(/^Amount/)).toHaveValue('5');
    expect(screen.getByRole('button', { name: 'Save withdrawal' })).toBeDisabled();
  });

  it('shows the figures again after the server refuses for the balance', async () => {
    api.enterWithdrawal.mockRejectedValue(
      new ApiError(
        422,
        'INSUFFICIENT_AVAILABLE_BALANCE',
        'The most that can be withdrawn now is 60 USD.',
      ),
    );
    api.refreshEntrySession.mockResolvedValue({
      ...SESSION,
      figures: [{ ...USD, reserved: '40', withdrawable: '60' }],
    });
    const user = userEvent.setup();
    mount();
    await choose(user);
    await fill(user, '65');
    // 65 is within the 70 shown; another operator's save has since lowered it.
    await user.click(screen.getByRole('button', { name: 'Save withdrawal' }));
    await user.click(screen.getByRole('button', { name: 'Confirm and withdraw' }));

    expect(
      await screen.findByText(/The most that can be withdrawn now is 60 USD/),
    ).toBeInTheDocument();
    await waitFor(() => expect(api.refreshEntrySession).toHaveBeenCalledWith('tok-1'));
  });

  it('renews the lock every thirty seconds while it is held', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    mount();
    await choose(user);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(api.renewEntrySession).toHaveBeenCalledWith('tok-1');
  });

  it('releases the lock when the page is left', async () => {
    const user = userEvent.setup();
    const { unmount } = mount();
    await choose(user);
    unmount();
    expect(api.endEntrySession).toHaveBeenCalledWith('tok-1', { keepalive: true });
  });

  it('with approval required: asks for a reason, offers to submit, and says the request was sent', async () => {
    api.approvalsRequired.mockResolvedValue({ WITHDRAWAL_ENTRY: true });
    api.enterWithdrawal.mockResolvedValue({ requestId: 'r-1', status: 'PENDING' });
    const user = userEvent.setup();
    mount();
    await choose(user);
    await fill(user, '5');
    const submit = await screen.findByRole('button', { name: 'Submit for approval' });
    await user.click(submit);
    expect(api.enterWithdrawal).not.toHaveBeenCalled(); // no reason yet

    await user.type(screen.getByLabelText(/^Why/), 'customer phoned');
    await user.click(screen.getByRole('button', { name: 'Submit for approval' }));
    await user.click(screen.getByRole('button', { name: 'Confirm and withdraw' }));
    expect(await screen.findByText(/Request sent/)).toBeInTheDocument();
    expect(api.enterWithdrawal).toHaveBeenCalledWith(
      expect.objectContaining({ amount: '5' }),
      'tok-1',
      'console-key-0001',
      'customer phoned',
    );
  });
});
