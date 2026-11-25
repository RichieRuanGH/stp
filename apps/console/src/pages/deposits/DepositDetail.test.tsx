import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import type { Deposit } from '../../api/types';
import { LangProvider } from '../../app/lang-state';
import { DepositDetail } from './DepositDetail';

// The risk panel has its own screen and needs a signed-in session; these tests are about the deposit's facts.
vi.mock('../../components/RiskPanel', () => ({ RiskPanel: () => null }));

/** A manual crypto entry, as `GET /deposits` returns it. */
const MANUAL_CRYPTO: Deposit = {
  txnId: '01a11950-524f-7fe3-ae73-29a973429c6e',
  providerTxnId: 'OPS-C1',
  receivedAt: '2026-10-08T04:00:00.000Z',
  occurredAt: '2026-10-08T03:00:00.000Z',
  channel: 'MANUAL',
  kind: 'CRYPTO',
  asset: 'USDT_TRX',
  grossAmount: '25.00',
  fee: null,
  senderDisplay: '****1234',
  reference: null,
  network: 'TRON',
  txHashDisplay: '****c09b',
  enteredBy: 'Lena (dev operator)',
  note: 'Client sent the hash by email',
  customerName: null,
  customerId: null,
  rooRooTransactionId: null,
  status: 'NEW',
  waitingReason: null,
  ageMinutes: 3,
};

function mount(deposit: Deposit) {
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter>
        <LangProvider>
          <DepositDetail deposit={deposit} />
        </LangProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

/** The value shown beside a label in the detail's key-value list. */
function valueOf(label: RegExp): string | null {
  const dt = screen.queryByText(label, { selector: 'dt' });
  return dt?.nextElementSibling?.textContent ?? null;
}

describe('DepositDetail: how the deposit was entered', () => {
  it('shows the end of the transaction hash of a crypto deposit', () => {
    // Required at entry because it is how the transfer is looked up on chain; it was stored
    // and then shown nowhere.
    mount(MANUAL_CRYPTO);
    expect(valueOf(/^Transaction hash$/)).toBe('****c09b');
  });

  it('names who entered a manual deposit, and shows their note', () => {
    mount(MANUAL_CRYPTO);
    expect(valueOf(/^Entered by$/)).toBe('Lena (dev operator)');
    expect(valueOf(/^Note$/)).toBe('Client sent the hash by email');
  });

  it('leaves out who entered it and the note when a channel pushed the deposit', () => {
    // Nobody typed a webhook deposit. An "Entered by: –" row would suggest someone was meant to.
    mount({ ...MANUAL_CRYPTO, channel: 'BCB', enteredBy: null, note: null });
    expect(valueOf(/^Entered by$/)).toBeNull();
    expect(valueOf(/^Note$/)).toBeNull();
  });
});
