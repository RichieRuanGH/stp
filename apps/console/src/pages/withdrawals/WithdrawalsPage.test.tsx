import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../api/errors';
import type { Withdrawal, WithdrawalDetail } from '../../api/types';
import { LangProvider } from '../../app/lang-state';
import { WithdrawalsPage } from './WithdrawalsPage';

const api = vi.hoisted(() => ({
  listWithdrawals: vi.fn(),
  getWithdrawal: vi.fn(),
  resolveWithdrawal: vi.fn(),
  permissions: [] as string[],
}));

vi.mock('../../api/withdrawals', () => ({
  listWithdrawals: api.listWithdrawals,
  getWithdrawal: api.getWithdrawal,
  resolveWithdrawal: api.resolveWithdrawal,
}));
vi.mock('../../app/auth-state', () => ({
  useAuth: () => ({ can: (p: string) => api.permissions.includes(p) }),
}));

const make = (over: Partial<Withdrawal> = {}): Withdrawal => ({
  withdrawalId: 'w-1',
  externalTransactionId: 'WD-1',
  customerId: 'c-1',
  customerName: 'Alpha',
  currency: 'USD',
  amount: '25.5',
  note: null,
  status: 'DONE',
  failureReason: null,
  roorooTransactionId: 'int-9',
  balanceAfter: '74.5',
  availableAfter: '74.5',
  roorooAvailableAtEntry: '100',
  reservedAtEntry: '0',
  checkedAt: '2026-11-05T01:00:00.000Z',
  enteredByName: 'Lena',
  resolvedByName: null,
  resolvedAt: null,
  resolutionNote: null,
  createdAt: '2026-11-05T01:00:00.000Z',
  updatedAt: '2026-11-05T01:00:05.000Z',
  ...over,
});

const detailOf = (w: Withdrawal): WithdrawalDetail => ({
  withdrawal: w,
  history: [
    {
      fromStatus: null,
      toStatus: 'PENDING',
      changedByName: 'Lena',
      reason: null,
      changedAt: w.createdAt,
    },
    {
      fromStatus: 'PENDING',
      toStatus: 'PROCESSING',
      changedByName: 'System',
      reason: null,
      changedAt: w.createdAt,
    },
  ],
  calls: [
    {
      attemptNo: 1,
      result: 'SUCCESS',
      httpStatus: 200,
      errorMessage: null,
      durationMs: 120,
      calledAt: w.createdAt,
    },
  ],
});

beforeEach(() => {
  for (const fn of [api.listWithdrawals, api.getWithdrawal, api.resolveWithdrawal]) fn.mockReset();
  api.permissions = [];
  api.listWithdrawals.mockResolvedValue({ rows: [make()], total: 1, wired: true });
  api.getWithdrawal.mockResolvedValue(detailOf(make()));
});

function mount() {
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter>
        <LangProvider>
          <WithdrawalsPage />
        </LangProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('WithdrawalsPage', () => {
  it('lists withdrawals with the amount, currency and a status badge', async () => {
    mount();
    const row = await screen.findByRole('row', { name: /WD-1/ });
    expect(row).toHaveTextContent('Alpha');
    expect(row).toHaveTextContent('25.5 USD');
    expect(within(row).getByText('Done')).toBeInTheDocument();
  });

  it('asks the API for the status and search the operator chose', async () => {
    const user = userEvent.setup();
    mount();
    await screen.findByRole('row', { name: /WD-1/ });
    await user.selectOptions(screen.getByRole('combobox', { name: 'Status' }), 'NEEDS_REVIEW');
    await waitFor(() =>
      expect(api.listWithdrawals).toHaveBeenLastCalledWith(
        expect.objectContaining({ status: 'NEEDS_REVIEW', offset: 0 }),
      ),
    );
    await user.type(screen.getByRole('searchbox', { name: 'Search' }), 'ab');
    await waitFor(() =>
      expect(api.listWithdrawals).toHaveBeenLastCalledWith(
        expect.objectContaining({ status: 'NEEDS_REVIEW', search: 'ab' }),
      ),
    );
  });

  it('opens a panel with the history and the calls, and no close form for a finished withdrawal', async () => {
    const user = userEvent.setup();
    api.permissions = ['WITHDRAWAL_RESOLVE'];
    mount();
    await user.click(await screen.findByRole('row', { name: /WD-1/ }));
    const panel = await screen.findByRole('dialog');
    expect(await within(panel).findByText('PROCESSING')).toBeInTheDocument();
    expect(within(panel).getByText('120 ms')).toBeInTheDocument();
    expect(within(panel).queryByText('Close this withdrawal')).not.toBeInTheDocument();
  });

  it('offers to close a withdrawal that needs review, to someone who may', async () => {
    const review = make({
      status: 'NEEDS_REVIEW',
      failureReason: 'No answer from RooRooEx',
      roorooTransactionId: null,
    });
    api.listWithdrawals.mockResolvedValue({ rows: [review], total: 1, wired: true });
    api.getWithdrawal.mockResolvedValue(detailOf(review));
    api.permissions = ['WITHDRAWAL_RESOLVE'];
    const user = userEvent.setup();
    mount();
    await user.click(await screen.findByRole('row', { name: /WD-1/ }));
    expect(await screen.findByText('Close this withdrawal')).toBeInTheDocument();
    expect(screen.getByText('No answer from RooRooEx')).toBeInTheDocument();
  });

  it('does not offer to close it to someone without WITHDRAWAL_RESOLVE', async () => {
    const review = make({ status: 'NEEDS_REVIEW', failureReason: 'unknown' });
    api.listWithdrawals.mockResolvedValue({ rows: [review], total: 1, wired: true });
    api.getWithdrawal.mockResolvedValue(detailOf(review));
    const user = userEvent.setup();
    mount();
    await user.click(await screen.findByRole('row', { name: /WD-1/ }));
    await screen.findByRole('dialog');
    expect(screen.queryByText('Close this withdrawal')).not.toBeInTheDocument();
  });

  it('reports a failed load instead of an empty list', async () => {
    api.listWithdrawals.mockRejectedValue(new ApiError(500, 'INTERNAL_ERROR', 'boom'));
    mount();
    expect(await screen.findByRole('alert')).toBeInTheDocument();
  });
});
