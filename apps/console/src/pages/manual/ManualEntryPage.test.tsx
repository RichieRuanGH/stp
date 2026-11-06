import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import { installFakeApi } from '../../test/fake-api';
import { chooseSender, pickerRoutes } from '../../test/whitelist-fixtures';
import { LangProvider } from '../../app/lang-state';
import { ManualEntryPage } from './ManualEntryPage';

/** A stored deposit, as `POST /deposits/manual` returns it. */
const SAVED = {
  txnId: '01a11950-524f-7fe3-ae73-29a973429c6e',
  providerTxnId: 'OPS-1',
  receivedAt: '2026-10-08T04:00:00.000Z',
  occurredAt: '2026-10-08T03:00:00.000Z',
  channel: 'MANUAL',
  kind: 'FIAT',
  asset: 'AUD',
  grossAmount: '12400.00',
  fee: null,
  senderDisplay: '****2231',
  reference: null,
  network: null,
  customerName: null,
  customerId: null,
  status: 'NEW',
  waitingReason: null,
  ageMinutes: 0,
};

function mount() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={['/deposits/manual']}>
        <LangProvider>
          <ManualEntryPage />
        </LangProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  window.localStorage.clear();
});

describe('ManualEntryPage', () => {
  it('shows the channel as a fixed MANUAL, not a choice', () => {
    mount();
    expect(screen.getByText('MANUAL')).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: /^Channel/ })).not.toBeInTheDocument();
  });

  it('says the transaction id is the duplicate key', () => {
    mount();
    expect(screen.getByText(/duplicate key/)).toBeInTheDocument();
  });

  it('says gross is credited and the fee is not deducted', () => {
    mount();
    expect(screen.getByText(/fee is not deducted/)).toBeInTheDocument();
  });

  it('shows the asset as text that follows the sender account, never as a control', () => {
    // One whitelist entry is one asset, so choosing the account chooses the asset.
    mount();
    expect(screen.queryByRole('textbox', { name: /Asset or currency/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: /Asset or currency/ })).not.toBeInTheDocument();
    expect(screen.getByTestId('asset-value')).toHaveTextContent('Choose a sender account above');
  });

  it('uses a text input for the amount, never type=number', () => {
    // A number input hands JavaScript a float and silently renormalises what was typed.
    mount();
    const amount = screen.getByLabelText(/Gross amount/);
    expect(amount).toHaveAttribute('type', 'text');
    expect(amount).toHaveAttribute('inputMode', 'decimal');
  });

  it('starts on fiat and asks to choose the sender account from the whitelist, not to type it', () => {
    mount();
    expect(screen.getByLabelText(/Sender account/).tagName.toLowerCase()).toBe('select');
    // The picker has an Institution code FILTER (a dropdown); there is no field to type one into.
    expect(screen.queryByRole('textbox', { name: /Institution code/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: /^Account number/ })).not.toBeInTheDocument();
  });

  it('offers a fuzzy search and filters in front of the account dropdown', () => {
    mount();
    expect(
      screen.getByRole('searchbox', { name: /Search by name, customer or account holder/ }),
    ).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Customer' })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Currency' })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Institution code' })).toBeInTheDocument();
  });

  it('swaps the field set when switching to crypto', async () => {
    const user = userEvent.setup();
    mount();
    await user.click(screen.getByRole('radio', { name: /Crypto/ }));
    // Still a chosen account, now filtered by network instead of institution code; the hash is typed.
    expect(screen.getByLabelText(/Sender account/)).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Network' })).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Institution code' })).not.toBeInTheDocument();
    expect(screen.getByLabelText(/Transaction hash/)).toBeInTheDocument();
    expect(screen.queryByLabelText(/Sender address/)).not.toBeInTheDocument();
  });

  it('says the reference is stored but never matched', () => {
    mount();
    expect(screen.getByText(/not used for matching/)).toBeInTheDocument();
  });

  it('blocks submit until the required fields are filled', async () => {
    const user = userEvent.setup();
    mount();
    await user.click(screen.getByRole('button', { name: /Save deposit/ }));
    expect((await screen.findAllByRole('alert')).length).toBeGreaterThanOrEqual(2);
  });

  it('rejects an amount in scientific notation at the form level', async () => {
    const user = userEvent.setup();
    mount();
    await user.type(screen.getByLabelText(/^Transaction ID(?! source)/), 'OPS-1');
    await user.type(screen.getByLabelText(/Gross amount/), '1e3');
    await user.click(screen.getByRole('button', { name: /Save deposit/ }));
    expect(await screen.findByText(/plain decimal amount/)).toBeInTheDocument();
  });

  /** Fills every required field and submits. The arrival time is already defaulted to now. */
  async function enterDeposit(
    user: ReturnType<typeof userEvent.setup>,
    transactionId: string,
    amount: string,
  ): Promise<void> {
    await user.type(screen.getByLabelText(/^Transaction ID(?! source)/), transactionId);
    await user.type(screen.getByLabelText(/Gross amount/), amount);
    await chooseSender(user);
    await user.click(screen.getByRole('button', { name: /Save deposit/ }));
  }

  it('accepts the smallest representable amount', async () => {
    // numeric(38,18)'s smallest step. It must survive as a string the whole way.
    installFakeApi({
      ...pickerRoutes(),
      'POST /api/v1/deposits/manual': { status: 201, body: { ...SAVED, providerTxnId: 'OPS-2' } },
    });
    const user = userEvent.setup();
    mount();
    await enterDeposit(user, 'OPS-2', '0.000000000000000001');
    expect(await screen.findByRole('status')).toHaveTextContent('OPS-2');
  });

  it('confirms with the transaction number the API stored, not the one typed', async () => {
    /**
     * The echo is the point: "saved" means the database holds it, not that the request left
     * the browser. Before this the form said "not connected yet" however the call went.
     */
    installFakeApi({
      ...pickerRoutes(),
      'POST /api/v1/deposits/manual': {
        status: 201,
        body: { ...SAVED, providerTxnId: 'OPS-2026-10-06-001' },
      },
    });
    const user = userEvent.setup();
    mount();
    await enterDeposit(user, 'OPS-2026-10-06-001', '12400.00');
    expect(await screen.findByRole('status')).toHaveTextContent('OPS-2026-10-06-001');
  });

  it('clears the form after a successful entry', async () => {
    /**
     * A form still showing the deposit you just entered, next to a message saying it was
     * entered, is ambiguous — and the obvious reaction is to press Save again. The second
     * press is refused as a duplicate, which reads as "it did not save" and sends the operator
     * looking for a deposit that is already there.
     *
     * Clearing it is also the answer to "what do I do next": enter the next one.
     */
    installFakeApi({
      ...pickerRoutes(),
      'POST /api/v1/deposits/manual': { status: 201, body: { ...SAVED, providerTxnId: 'OPS-4' } },
    });
    const user = userEvent.setup();
    mount();
    await enterDeposit(user, 'OPS-4', '99.50');
    await screen.findByRole('status');

    expect(screen.getByLabelText(/^Transaction ID(?! source)/)).toHaveValue('');
    // Back to "choose an account": the asset is not carried over to the next deposit.
    expect(screen.getByTestId('asset-value')).toHaveTextContent('Choose a sender account above');
    expect(screen.getByLabelText(/Gross amount/)).toHaveValue('');
    // The arrival time keeps a usable default rather than emptying a required field.
    expect(screen.getByLabelText(/Arrived at/)).not.toHaveValue('');

    /**
     * The account fields too, and these matter most.
     *
     * They are what the sender is matched on. Left filled while every other field cleared, the
     * form LOOKS fresh — so the next deposit, for a different customer, carries the previous
     * sender's account number, matches that customer's whitelist entry, and credits the wrong
     * person. Nothing downstream can tell that apart from a correct entry.
     */
    expect(screen.getByLabelText(/Sender account/)).toHaveValue('');
  });

  it('keeps the form when the entry was refused, so it can be corrected', async () => {
    // The opposite case. Clearing here would make the operator retype everything to fix one
    // field, and the message names the field.
    installFakeApi({
      ...pickerRoutes(),
      'POST /api/v1/deposits/manual': {
        status: 422,
        body: {
          code: 'DEPOSIT_NOT_UNDERSTOOD',
          message: 'amount must be above zero',
          requestId: 'r',
        },
      },
    });
    const user = userEvent.setup();
    mount();
    await enterDeposit(user, 'OPS-5', '99.50');
    await screen.findByRole('alert');
    expect(screen.getByLabelText(/^Transaction ID(?! source)/)).toHaveValue('OPS-5');
  });

  it('shows the API wording when the entry is kept but not understood', async () => {
    // 422 DEPOSIT_NOT_UNDERSTOOD: the message was stored and the reason recorded, so the
    // operator needs to know WHICH field, not just that something went wrong.
    installFakeApi({
      ...pickerRoutes(),
      'POST /api/v1/deposits/manual': {
        status: 422,
        body: {
          code: 'DEPOSIT_NOT_UNDERSTOOD',
          message: 'amount must be a decimal above zero, got "0"',
          requestId: 'r-1',
        },
      },
    });
    const user = userEvent.setup();
    mount();
    await enterDeposit(user, 'OPS-3', '12400.00');
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/amount must be a decimal above zero/);
  });

  it('renders the duplicate-transaction-id error slot', () => {
    // CLAUDE.md names 409 DUPLICATE_TRANSACTION_ID as a contract. Its rendering slot exists
    // now so that wiring the API is filling a slot rather than inventing a UI state.
    mount();
    expect(screen.getByTestId('duplicate-error-slot')).toBeInTheDocument();
  });

  it('renders in Chinese', async () => {
    window.localStorage.setItem('stp-lang', 'zh');
    mount();
    expect(screen.getByLabelText(/^交易号(?!来源)/)).toBeInTheDocument();
    expect(screen.getByLabelText(/总金额/)).toBeInTheDocument();
    expect(screen.getByText(/去重键/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /保存入金/ })).toBeInTheDocument();
  });
});
