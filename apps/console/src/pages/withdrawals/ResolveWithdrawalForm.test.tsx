import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../api/errors';
import type { Withdrawal } from '../../api/types';
import { LangProvider } from '../../app/lang-state';
import { ResolveWithdrawalForm } from './ResolveWithdrawalForm';

const resolve = vi.hoisted(() => vi.fn());
/** An answer that refuses, given as a plain function: a rejecting `vi.fn` is reported as an unhandled error. */
const refuse = vi.hoisted(() => ({ with: null as (() => Promise<never>) | null }));
vi.mock('../../api/withdrawals', () => ({
  resolveWithdrawal: (...args: unknown[]) => (refuse.with ? refuse.with() : resolve(...args)),
}));

const w = { withdrawalId: 'w-1', status: 'NEEDS_REVIEW' } as Withdrawal;

beforeEach(() => {
  resolve.mockReset();
  refuse.with = null;
});

function mount(onResolved = vi.fn()) {
  render(
    <LangProvider>
      <ResolveWithdrawalForm withdrawal={w} onResolved={onResolved} />
    </LangProvider>,
  );
  return onResolved;
}

describe('ResolveWithdrawalForm', () => {
  it('keeps the button off until a choice is made', () => {
    mount();
    expect(screen.getByRole('button', { name: 'Close withdrawal' })).toBeDisabled();
  });

  it('refuses a note under five characters without calling the API', async () => {
    const user = userEvent.setup();
    mount();
    await user.click(screen.getByRole('radio', { name: 'Confirmed debited' }));
    await user.type(screen.getByLabelText('What you checked'), 'ok');
    await user.click(screen.getByRole('button', { name: 'Close withdrawal' }));
    expect(await screen.findByText('Write at least five characters')).toBeInTheDocument();
    expect(resolve).not.toHaveBeenCalled();
  });

  it('sends the outcome, the note and the RooRooEx id for a debited withdrawal', async () => {
    resolve.mockResolvedValue({ ...w, status: 'DONE' });
    const user = userEvent.setup();
    const onResolved = mount();
    await user.click(screen.getByRole('radio', { name: 'Confirmed debited' }));
    await user.type(screen.getByLabelText('What you checked'), 'Integral ticket 123');
    await user.type(screen.getByLabelText('RooRooEx transaction ID (optional)'), 'int-123');
    await user.click(screen.getByRole('button', { name: 'Close withdrawal' }));
    await waitFor(() => expect(onResolved).toHaveBeenCalled());
    expect(resolve).toHaveBeenCalledWith('w-1', {
      outcome: 'DEBITED',
      note: 'Integral ticket 123',
      roorooTransactionId: 'int-123',
    });
  });

  it('does not ask for a RooRooEx id when it was not debited', async () => {
    resolve.mockResolvedValue({ ...w, status: 'FAILED' });
    const user = userEvent.setup();
    mount();
    await user.click(screen.getByRole('radio', { name: 'Confirmed not debited' }));
    expect(screen.queryByLabelText('RooRooEx transaction ID (optional)')).not.toBeInTheDocument();
    await user.type(screen.getByLabelText('What you checked'), 'No such ticket');
    await user.click(screen.getByRole('button', { name: 'Close withdrawal' }));
    await waitFor(() => expect(resolve).toHaveBeenCalled());
    expect(resolve).toHaveBeenCalledWith('w-1', { outcome: 'NOT_DEBITED', note: 'No such ticket' });
  });

  it('says so when someone else got there first', async () => {
    refuse.with = async () => {
      throw new ApiError(409, 'ALREADY_RESOLVED', 'closed');
    };
    const user = userEvent.setup();
    const onResolved = mount();
    await user.click(screen.getByRole('radio', { name: 'Confirmed debited' }));
    await user.type(screen.getByLabelText('What you checked'), 'checked it');
    await user.click(screen.getByRole('button', { name: 'Close withdrawal' }));
    expect(
      await screen.findByText('Someone else has already closed this withdrawal.'),
    ).toBeInTheDocument();
    expect(onResolved).not.toHaveBeenCalled();
  });
});
