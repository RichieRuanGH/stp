import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { installFakeApi } from '../../test/fake-api';
import { LangProvider } from '../../app/lang-state';
import { DepositsPage } from './DepositsPage';

/** One deposit, shaped as the API returns it. */
const DEPOSIT = {
  txnId: '01a11950-524f-7fe3-ae73-29a973429c6e',
  providerTxnId: 'BCB-2026-100481',
  receivedAt: '2026-10-08T02:20:56.772Z',
  occurredAt: '2026-10-08T02:14:00.000Z',
  channel: 'MANUAL',
  kind: 'FIAT',
  asset: 'AUD',
  grossAmount: '48250.00',
  fee: null,
  senderDisplay: 'Harbour Lane Capital',
  reference: 'INV-4471',
  network: null,
  customerName: 'Harbour Lane Capital',
  customerId: 'c-1',
  rooRooTransactionId: null,
  status: 'PROCESSING',
  waitingReason: null,
  ageMinutes: 12,
};

function mount(route = '/deposits') {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[route]}>
        <LangProvider>
          <DepositsPage />
        </LangProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('DepositsPage', () => {
  /**
   * The column is headed "Transaction no", and the number an operator knows a deposit by is the
   * one they typed — `BCB-2026-100481`. The live page rendered `txnId` there, our internal
   * UUID, which tells them nothing and cannot be matched against their own records.
   */
  it('shows the operator-facing transaction number, not the internal id', async () => {
    installFakeApi({
      'GET /api/v1/deposits': { status: 200, body: { rows: [DEPOSIT], total: 1 } },
    });
    mount();

    expect(await screen.findByText('BCB-2026-100481')).toBeInTheDocument();
    expect(screen.queryByText(DEPOSIT.txnId)).not.toBeInTheDocument();
  });

  it('shows the amount as the API formatted it, without re-deriving it', async () => {
    // numeric(38,18) comes back as 48250.000000000000000000; the API trims it. The console must
    // not do arithmetic on an amount — it is a string the whole way.
    installFakeApi({
      'GET /api/v1/deposits': { status: 200, body: { rows: [DEPOSIT], total: 1 } },
    });
    mount();
    expect(await screen.findByText('48250.00')).toBeInTheDocument();
  });

  it('shows the stage counts the API reports', async () => {
    // They were hard-coded to zero, so the header read 0 while rows were listed below it.
    installFakeApi({
      'GET /api/v1/deposits': { status: 200, body: { rows: [DEPOSIT], total: 1 } },
      'GET /api/v1/deposits/counts': {
        status: 200,
        body: {
          NEW: 0,
          PROCESSING: 2,
          WAITING_CONFIRM: 3,
          DONE: 0,
          FAILED: 0,
          byReason: { NO_CUSTOMER_MATCH: 2, CUSTOMER_SUSPENDED: 1 },
        },
      },
    });
    const { container } = mount();
    await screen.findByText('BCB-2026-100481');
    await waitFor(() => {
      const values = [...container.querySelectorAll('button.stage .val')].map((x) => x.textContent);
      expect(values).toContain('2');
      expect(values).toContain('3');
    });
  });

  it('renders the page lead copy from the prototype', async () => {
    mount();
    expect(
      await screen.findByText(
        /Every deposit pushed by a channel, from receipt to RooRoo crediting/,
      ),
    ).toBeInTheDocument();
  });

  it('renders the stage pipeline with every status at zero and none selected', async () => {
    const { container } = mount();
    expect(await screen.findByRole('button', { name: /Waiting Confirm/ })).toBeInTheDocument();
    const values = [...container.querySelectorAll('button.stage .val')].map((x) => x.textContent);
    expect(values).toEqual(['0', '0', '0', '0', '0']);
    expect(container.querySelector('button.stage[aria-pressed="true"]')).toBeNull();
    // As in the prototype, "Show all stages" only appears once something is filtered.
    expect(screen.queryByRole('button', { name: /Show all stages/ })).toBeNull();
  });

  it('renders all nine prototype columns', async () => {
    mount();
    for (const header of [
      'Received',
      'Transaction no',
      'Channel',
      'Asset',
      'Amount',
      'Sender',
      'Customer',
      'Status',
      'Age',
    ]) {
      expect(
        await screen.findByRole('columnheader', { name: header }),
        `missing column ${header}`,
      ).toBeInTheDocument();
    }
  });

  it('shows the real empty state, not a blank area', async () => {
    mount();
    expect(
      await screen.findByText(
        /No deposits match these filters\. Clear the search or pick another stage\./,
      ),
    ).toBeInTheDocument();
  });

  /**
   * These four replace a test that asserted the page "says the data source is not connected
   * yet". It passed for the wrong reason: the callout was driven by `query.data?.wired ?? false`,
   * so it rendered in the loading frame — before any answer — and the assertion caught it there.
   * It would have passed whatever the page did with a real answer, and it hid the live defect,
   * which is that the same expression reads false forever on a failed request. An operator whose
   * session had idled out was told the API was not connected.
   */
  it('does not claim the API is unconnected while the first request is in flight', async () => {
    mount();
    expect(screen.queryByText(/not connected/)).not.toBeInTheDocument();
    await screen.findByRole('table');
  });

  it('never claims the API is unconnected once it has answered, because deposits are wired', async () => {
    installFakeApi({
      'GET /api/v1/deposits': { status: 200, body: { rows: [DEPOSIT], total: 1 } },
    });
    mount();
    await screen.findByText('BCB-2026-100481');
    expect(screen.queryByText(/not connected/)).not.toBeInTheDocument();
  });

  it('reports a failed request instead of showing it as an empty list', async () => {
    /**
     * The live symptom. A refused request left `query.data` undefined, which the page read as
     * "no rows", so the table said "No deposits match these filters" — advice to change a filter,
     * for a list that was never fetched. There are 11 deposits in the database and the operator
     * was looking at a page telling them to clear their search.
     */
    installFakeApi({
      'GET /api/v1/deposits': {
        status: 500,
        body: { code: 'UNEXPECTED_ERROR', message: 'Something went wrong.', requestId: 'req-7' },
      },
    });
    mount();

    const notice = await screen.findByRole('alert');
    expect(notice).toHaveTextContent(/could not be loaded/i);
    expect(notice).toHaveTextContent('Something went wrong.');
    expect(screen.queryByText(/No deposits match these filters/)).not.toBeInTheDocument();
  });

  it('shows the request id on a failure, so a developer can find it in the log', async () => {
    // Developer guide §9: every error carries a requestId. It is the only thing that ties what
    // the operator saw to the line in the API's log, and an operator can read it out over chat.
    installFakeApi({
      'GET /api/v1/deposits': {
        status: 500,
        body: { code: 'UNEXPECTED_ERROR', message: 'Something went wrong.', requestId: 'req-7' },
      },
    });
    mount();
    expect(await screen.findByRole('alert')).toHaveTextContent('req-7');
  });

  it('shows the match-engine cadence note from the prototype', async () => {
    mount();
    expect(await screen.findByText(/Matching runs every 5 minutes/)).toBeInTheDocument();
  });

  it('filters by stage and reflects the choice in the pressed state', async () => {
    const user = userEvent.setup();
    mount();
    await user.click(await screen.findByRole('button', { name: /^Done/ }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /^Done/ })).toHaveAttribute('aria-pressed', 'true');
    });
  });

  it('reads an initial stage filter out of the URL', async () => {
    mount('/deposits?stage=WAITING_CONFIRM');
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Waiting Confirm/ })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
    });
  });

  // Review Focus 4.
  it('falls back to all stages for an unparseable stage parameter', async () => {
    const { container } = mount('/deposits?stage=BANANA');
    await screen.findByRole('button', { name: /Waiting Confirm/ });
    expect(container.querySelector('button.stage[aria-pressed="true"]')).toBeNull();
  });

  it('offers the channel and type filters and the search box', async () => {
    mount();
    expect(await screen.findByRole('combobox', { name: /Channel/ })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: /Type/ })).toBeInTheDocument();
    expect(screen.getByRole('searchbox')).toBeInTheDocument();
  });

  it('lists the channels the API returns, so a new channel needs no console change', async () => {
    installFakeApi({
      'GET /api/v1/deposits/channels': {
        body: [
          { channelCode: 'MANUAL', channelName: 'Manual entry', status: 'ACTIVE' },
          { channelCode: 'ZAI', channelName: 'Zai', status: 'ACTIVE' },
        ],
      },
    });
    mount();
    const channel = await screen.findByRole('combobox', { name: /Channel/ });
    await waitFor(() => expect(channel).toHaveTextContent('ZAI'));
    expect(channel).toHaveTextContent('MANUAL');
    expect(channel).not.toHaveTextContent('Fireblocks');
  });

  it('types into search without crashing on zero rows', async () => {
    const user = userEvent.setup();
    mount();
    await user.type(await screen.findByRole('searchbox'), 'DP-260002');
    expect(screen.getByRole('searchbox')).toHaveValue('DP-260002');
    expect(screen.getByText(/No deposits match these filters/)).toBeInTheDocument();
  });

  it('renders the pager with both buttons disabled at zero rows', async () => {
    mount();
    expect(await screen.findByRole('button', { name: /Previous/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: /Next/ })).toBeDisabled();
  });

  it('renders the whole page in Chinese', async () => {
    window.localStorage.setItem('stp-lang', 'zh');
    mount();
    expect(
      await screen.findByText(/渠道推送的每一笔入金，从接收到 RooRoo 入账/),
    ).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: '交易号' })).toBeInTheDocument();
    expect(screen.getByText(/没有符合条件的入金/)).toBeInTheDocument();
    window.localStorage.clear();
  });
});
