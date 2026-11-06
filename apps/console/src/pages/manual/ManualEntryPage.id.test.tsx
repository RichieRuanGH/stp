import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as deposits from '../../api/deposits';
import { ApiError } from '../../api/errors';
import { LangProvider } from '../../app/lang-state';
import { ManualEntryPage } from './ManualEntryPage';
import { newRandomTransactionId, RANDOM_ID_PREFIX, TRANSACTION_ID_PATTERN } from './transaction-id';

/**
 * The Transaction ID field: typed by hand, or generated beside it — by RooRooEx, or at random as
 * `RooRoo_STP_…`. The ID is also what RooRooEx is given as the external transaction ID when the
 * deposit is credited, which is why its format is checked here.
 */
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
  vi.restoreAllMocks();
  window.localStorage.clear();
});

describe('random transaction IDs', () => {
  it('are RooRoo_STP_ and twelve upper-case hex digits, and always acceptable', () => {
    for (let i = 0; i < 50; i++) {
      const id = newRandomTransactionId();
      expect(id.startsWith(RANDOM_ID_PREFIX)).toBe(true);
      expect(id).toMatch(/^RooRoo_STP_[0-9A-F]{12}$/);
      expect(TRANSACTION_ID_PATTERN.test(id)).toBe(true);
    }
  });

  it('are not the same twice', () => {
    expect(new Set(Array.from({ length: 200 }, newRandomTransactionId)).size).toBe(200);
  });
});

describe('ManualEntryPage: the Transaction ID', () => {
  it('can be typed by hand', async () => {
    const user = userEvent.setup();
    mount();
    await user.type(screen.getByLabelText(/^Transaction ID(?! source)/), 'MY-OWN_ID.01');
    expect(screen.getByLabelText(/^Transaction ID(?! source)/)).toHaveValue('MY-OWN_ID.01');
  });

  it('offers EventID and Random as radio buttons, named only, with EventID chosen', () => {
    mount();
    expect(screen.getByRole('radio', { name: 'EventID' })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'Random' })).not.toBeChecked();
    // Names, not explanations: no select and no format description beside them.
    expect(screen.queryByRole('combobox', { name: /generate/i })).not.toBeInTheDocument();
    expect(screen.queryByText(/letters, digits/i)).not.toBeInTheDocument();
  });

  it('asks RooRooEx for the ID when EventID is chosen, and puts the answer in the field', async () => {
    const spy = vi.spyOn(deposits, 'newRooRooTransactionId').mockResolvedValue('3545504999');
    const user = userEvent.setup();
    mount();

    await user.click(screen.getByRole('button', { name: 'Generate ID' }));

    await waitFor(() =>
      expect(screen.getByLabelText(/^Transaction ID(?! source)/)).toHaveValue('3545504999'),
    );
    expect(spy).toHaveBeenCalledOnce();
  });

  it('can be made at random instead, without asking RooRooEx', async () => {
    const spy = vi.spyOn(deposits, 'newRooRooTransactionId').mockResolvedValue('never-used');
    const user = userEvent.setup();
    mount();

    await user.click(screen.getByRole('radio', { name: 'Random' }));
    await user.click(screen.getByRole('button', { name: 'Generate ID' }));

    expect((screen.getByLabelText(/^Transaction ID(?! source)/) as HTMLInputElement).value).toMatch(
      /^RooRoo_STP_[0-9A-F]{12}$/,
    );
    expect(spy).not.toHaveBeenCalled();
  });

  it('replaces what was typed, and each press makes a different one', async () => {
    const user = userEvent.setup();
    mount();
    await user.click(screen.getByRole('radio', { name: 'Random' }));
    await user.type(screen.getByLabelText(/^Transaction ID(?! source)/), 'typed');

    await user.click(screen.getByRole('button', { name: 'Generate ID' }));
    const first = (screen.getByLabelText(/^Transaction ID(?! source)/) as HTMLInputElement).value;
    await user.click(screen.getByRole('button', { name: 'Generate ID' }));
    const second = (screen.getByLabelText(/^Transaction ID(?! source)/) as HTMLInputElement).value;

    expect(first).toMatch(/^RooRoo_STP_/);
    expect(second).toMatch(/^RooRoo_STP_/);
    expect(second).not.toBe(first);
  });

  it('says so, and suggests the other option, when RooRooEx cannot give one', async () => {
    vi.spyOn(deposits, 'newRooRooTransactionId').mockRejectedValue(
      new ApiError(502, 'EXTERNAL_ID_UNAVAILABLE', 'RooRooEx could not provide an ID: not set up'),
    );
    const user = userEvent.setup();
    mount();

    await user.click(screen.getByRole('button', { name: 'Generate ID' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/Could not get an ID from RooRooEx/);
    expect(alert).toHaveTextContent(/not set up/);
    expect(alert).toHaveTextContent(/Choose Random/);
    expect(screen.getByLabelText(/^Transaction ID(?! source)/)).toHaveValue('');
  });

  it('refuses characters RooRooEx cannot be given, before anything is sent', async () => {
    const save = vi.spyOn(deposits, 'createManualDeposit');
    const user = userEvent.setup();
    mount();

    await user.type(screen.getByLabelText(/^Transaction ID(?! source)/), 'has a space/slash');
    await user.type(screen.getByLabelText(/Gross amount/), '1');
    await user.click(screen.getByRole('button', { name: /Save deposit/ }));

    expect(
      await screen.findByText(/Use 1 to 64 letters, digits, underscore, dot or hyphen/),
    ).toBeInTheDocument();
    expect(save).not.toHaveBeenCalled();
  });
});
