import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as deposits from '../../api/deposits';
import { ApiError } from '../../api/errors';
import { LangProvider } from '../../app/lang-state';
import { installFakeApi } from '../../test/fake-api';
import {
  BANK_ENTRY,
  chooseSender,
  CRYPTO_ENTRY,
  pickerRoutes,
} from '../../test/whitelist-fixtures';
import { ManualEntryPage } from './ManualEntryPage';

/** Findings from the final review (2026-10-06): each test failed before its fix. */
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

describe('ManualEntryPage — review findings', () => {
  // Important 1: with the account left out, Save did nothing and said nothing.
  it('says the sender account must be chosen when a fiat entry has none', async () => {
    const user = userEvent.setup();
    mount();
    await user.type(screen.getByLabelText(/Transaction ID/), 'T1');
    await user.type(screen.getByLabelText(/Asset or currency/), 'AUD');
    await user.type(screen.getByLabelText(/Gross amount/), '100');
    await user.click(screen.getByRole('button', { name: /Save deposit/ }));
    expect(
      await screen.findByText('Choose the sender account from the whitelist'),
    ).toBeInTheDocument();
  });

  // Important 2: validation messages stayed English in 中文.
  it('shows validation messages in Chinese when the console is in 中文', async () => {
    window.localStorage.setItem('stp-lang', 'zh');
    const user = userEvent.setup();
    mount();
    await user.type(screen.getByLabelText(/总金额/), '1e3');
    await user.click(screen.getByRole('button', { name: /保存入金/ }));
    expect(await screen.findByText('请填写交易号')).toBeInTheDocument();
    expect(screen.getByText(/请输入普通小数金额/)).toBeInTheDocument();
  });

  it('shows the missing-account message in Chinese too', async () => {
    window.localStorage.setItem('stp-lang', 'zh');
    const user = userEvent.setup();
    mount();
    await user.click(screen.getByRole('button', { name: /保存入金/ }));
    expect(await screen.findByText('请从白名单中选择付款账户')).toBeInTheDocument();
  });

  // Important 6: the payload sent to the API was hard-coded empty.
  it('sends the entered values, with empty optionals as null and the sender account as the chosen entry', async () => {
    installFakeApi(pickerRoutes());
    const spy = vi.spyOn(deposits, 'createManualDeposit').mockResolvedValue({
      txnId: '01a11950-524f-7fe3-ae73-29a973429c6e',
      providerTxnId: 'OPS-1',
      receivedAt: '2026-10-08T04:00:00.000Z',
      occurredAt: '2026-10-08T03:00:00.000Z',
      channel: 'MANUAL',
      kind: 'FIAT',
      asset: 'AUD',
      grossAmount: '0.000000000000000001',
      fee: null,
      senderDisplay: '****2231',
      reference: null,
      network: null,
      txHashDisplay: null,
      enteredBy: null,
      note: null,
      customerName: null,
      customerId: null,
      rooRooTransactionId: null,
      status: 'NEW',
      waitingReason: null,
      ageMinutes: 0,
    });
    const user = userEvent.setup();
    mount();
    await user.type(screen.getByLabelText(/Transaction ID/), '  OPS-1  ');
    await user.type(screen.getByLabelText(/Asset or currency/), 'AUD');
    await user.type(screen.getByLabelText(/Gross amount/), '0.000000000000000001');
    await chooseSender(user);
    await user.click(screen.getByRole('button', { name: /Save deposit/ }));
    await waitFor(() => expect(spy).toHaveBeenCalledOnce());
    expect(spy.mock.calls[0]?.[0]).toEqual({
      // Defaulted to now by the form and converted to an absolute instant on submit. Asserted
      // loosely because it is a clock reading: what matters is that it is sent at all, since
      // `occurred_at` is NOT NULL and nothing else can supply it.
      occurredAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
      channel: 'MANUAL',
      kind: 'FIAT',
      transactionId: 'OPS-1',
      asset: 'AUD',
      grossAmount: '0.000000000000000001',
      fee: null,
      // The account is the entry that was chosen; the API fills in what it stands for.
      whitelistEntryId: BANK_ENTRY.entryId,
      senderInstitutionCode: null,
      senderAccountNumber: null,
      reference: null,
      senderAccountName: null,
      note: null,
      network: null,
      txHash: null,
      senderAddress: null,
      tag: null,
      receivingAccount: null,
    });
  });

  // Important 6: a 409 DUPLICATE_TRANSACTION_ID had an empty slot and no rendering.
  it('shows the duplicate-transaction message when the API answers 409', async () => {
    vi.spyOn(deposits, 'createManualDeposit').mockRejectedValue(
      new ApiError(409, 'DUPLICATE_TRANSACTION_ID', 'This transaction ID was already entered.'),
    );
    installFakeApi(pickerRoutes(CRYPTO_ENTRY));
    const user = userEvent.setup();
    mount();
    await user.click(screen.getByRole('radio', { name: /Crypto/ }));
    await user.type(screen.getByLabelText(/Transaction ID/), 'OPS-1');
    await user.type(screen.getByLabelText(/Asset or currency/), 'USDT_TRX');
    await user.type(screen.getByLabelText(/Gross amount/), '25');
    await chooseSender(user, CRYPTO_ENTRY);
    await user.type(screen.getByLabelText(/Transaction hash/), 'a3f1c0de9b');
    await user.click(screen.getByRole('button', { name: /Save deposit/ }));
    const slot = await screen.findByTestId('duplicate-error-slot');
    await waitFor(() => expect(slot).toHaveTextContent(/already been entered/));
    expect(screen.queryByRole('status')).toBeNull();
  });
});
