import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LangProvider } from '../../app/lang-state';
import {
  BANK_ENTRY,
  chooseSender,
  CRYPTO_ENTRY,
  pickerRoutes,
} from '../../test/whitelist-fixtures';
import { ManualEntryPage } from './ManualEntryPage';

/**
 * What the page sends, and what it does with each kind of answer.
 *
 * These tests look at the requests that cross to the API — their idempotency key, their body,
 * how many there are — because that is the contract: the API deduplicates on the key and
 * stores the body. A second request is a second attempt at a deposit, whatever the screen says.
 */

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
  senderDisplay: 'Harbour Lane Capital',
  reference: null,
  network: null,
  customerName: null,
  customerId: null,
  status: 'NEW',
  waitingReason: null,
  ageMinutes: 0,
};

type Reply = { readonly status: number; readonly body: unknown } | 'drop' | 'hold';
type Sent = { readonly key: string | null; readonly body: Record<string, unknown> };

/**
 * The API, answering each `POST /deposits/manual` with the next scripted reply.
 *
 * `drop` rejects the fetch the way a lost connection does. `hold` leaves the request open until
 * `release()`, which is what a slow save looks like from the page.
 */
function scriptApi(replies: Reply[]) {
  const sent: Sent[] = [];
  let release: () => void = () => undefined;

  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost');
    if (url.pathname !== '/api/v1/deposits/manual') {
      // The account picker's reads: the whitelist of the kind asked for, its filter values and
      // the customers. Everything else is an empty list.
      const entry =
        url.searchParams.get('entryType') === 'CRYPTO_ADDRESS' ? CRYPTO_ENTRY : BANK_ENTRY;
      const routes = pickerRoutes(entry);
      const hit = routes[`GET ${url.pathname}`];
      return {
        ok: true,
        status: 200,
        json: async () => hit?.body ?? { rows: [], total: 0 },
      } as Response;
    }
    sent.push({
      key: new Headers(init?.headers).get('idempotency-key'),
      body: JSON.parse(String(init?.body)) as Record<string, unknown>,
    });

    const reply = replies.shift() ?? { status: 201, body: SAVED };
    if (reply === 'drop') throw new TypeError('Failed to fetch');
    if (reply === 'hold') {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
    }
    const answer = reply === 'hold' ? { status: 201, body: SAVED } : reply;
    return {
      ok: answer.status >= 200 && answer.status < 300,
      status: answer.status,
      json: async () => answer.body,
    } as Response;
  }) as unknown as typeof fetch;

  return { sent, release: () => release() };
}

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

type User = ReturnType<typeof userEvent.setup>;
const save = () => screen.getByRole('button', { name: /Save deposit/ });

/** Fills a complete fiat entry. The arrival time is already defaulted to now. */
async function fillFiat(user: User, transactionId = 'OPS-1', amount = '12400.00') {
  await user.type(screen.getByLabelText(/Transaction ID/), transactionId);
  await user.type(screen.getByLabelText(/Asset or currency/), 'AUD');
  await user.type(screen.getByLabelText(/Gross amount/), amount);
  await chooseSender(user);
}

/** Fills a complete crypto entry. */
async function fillCrypto(user: User) {
  await user.click(screen.getByRole('radio', { name: /Crypto/ }));
  await user.type(screen.getByLabelText(/Transaction ID/), 'OPS-C1');
  await user.type(screen.getByLabelText(/Asset or currency/), 'USDT_TRX');
  await user.type(screen.getByLabelText(/Gross amount/), '25');
  await chooseSender(user, CRYPTO_ENTRY);
  await user.type(screen.getByLabelText(/Transaction hash/), 'a3f1c0de9b');
}

afterEach(() => {
  window.localStorage.clear();
});

describe('ManualEntryPage: saving once', () => {
  it('disables Save while the entry is being saved', async () => {
    // A second press during a slow save used to send a second request under a new key. The
    // first stored the deposit; the second was refused as a duplicate of it, and the page
    // ended on "already entered, nothing was saved" — about a deposit that had been saved.
    const api = scriptApi(['hold']);
    const user = userEvent.setup();
    mount();
    await fillFiat(user);

    await user.click(save());
    await waitFor(() => expect(save()).toBeDisabled());
    await user.click(save());
    expect(api.sent).toHaveLength(1);

    api.release();
    expect(await screen.findByRole('status')).toHaveTextContent('OPS-1');
    expect(save()).toBeEnabled();
  });

  it('retries under the same key after the connection dropped', async () => {
    // The first request may well have been stored; only its answer was lost. The same key is
    // what lets the API answer the retry with that deposit instead of refusing it.
    const api = scriptApi(['drop', { status: 200, body: SAVED }]);
    const user = userEvent.setup();
    mount();
    await fillFiat(user);

    await user.click(save());
    await screen.findByRole('alert');
    await user.click(save());
    await screen.findByRole('status');

    expect(api.sent).toHaveLength(2);
    expect(api.sent[0]?.key).toBeTruthy();
    expect(api.sent[1]?.key).toBe(api.sent[0]?.key);
  });

  it('says that saving again is safe when the connection dropped', async () => {
    scriptApi(['drop']);
    const user = userEvent.setup();
    mount();
    await fillFiat(user);
    await user.click(save());
    expect(await screen.findByRole('alert')).toHaveTextContent(
      /not known whether.*safe to save again/i,
    );
  });

  it('sends a corrected entry under a new key', async () => {
    // Under the old key the API would answer with the first attempt, not the correction.
    const api = scriptApi([
      {
        status: 422,
        body: { code: 'DEPOSIT_NOT_UNDERSTOOD', message: 'amount is wrong', requestId: 'r' },
      },
      { status: 201, body: SAVED },
    ]);
    const user = userEvent.setup();
    mount();
    await fillFiat(user, 'OPS-1', '99.50');
    await user.click(save());
    await screen.findByRole('alert');

    await user.clear(screen.getByLabelText(/Gross amount/));
    await user.type(screen.getByLabelText(/Gross amount/), '99.75');
    await user.click(save());
    await screen.findByRole('status');

    expect(api.sent[1]?.key).not.toBe(api.sent[0]?.key);
  });
});

describe('ManualEntryPage: what is sent', () => {
  it('sends the sender name and the note with a fiat entry', async () => {
    // The sender name is the only thing the deposit list can show as the payer of a fiat
    // deposit; without it every manual entry read "—".
    const api = scriptApi([{ status: 201, body: SAVED }]);
    const user = userEvent.setup();
    mount();
    await fillFiat(user);
    await user.type(screen.getByLabelText(/Sender name/), 'Harbour Lane Capital');
    await user.type(screen.getByLabelText(/Note/), 'From the CBA statement of 8 Oct');
    await user.click(save());
    await screen.findByRole('status');

    expect(api.sent[0]?.body).toMatchObject({
      senderAccountName: 'Harbour Lane Capital',
      note: 'From the CBA statement of 8 Oct',
    });
  });

  it('sends the transaction hash and the note with a crypto entry', async () => {
    const api = scriptApi([{ status: 201, body: { ...SAVED, providerTxnId: 'OPS-C1' } }]);
    const user = userEvent.setup();
    mount();
    await fillCrypto(user);
    await user.type(screen.getByLabelText(/Note/), 'Client sent the hash by email');
    await user.click(save());
    await screen.findByRole('status');

    /**
     * The WHOLE body, not a subset. This literal is the console's half of a contract:
     * `apps/api/test/manual-entry.int-spec.ts` ("accepts a crypto entry chosen from the
     * whitelist, exactly as the console sends it") posts the same body to the real API. The form
     * once sent crypto entries with no hash, and every test passed because none of them put the
     * console's request in front of the API. If this body changes, change that test with it.
     *
     * The sender is the chosen whitelist entry: the network, address and memo are filled in by
     * the API from it, so none of them is here. A crypto deposit has no account holder, so there
     * is no `senderAccountName` either.
     */
    expect(api.sent[0]?.body).toEqual({
      rail: 'CRYPTO',
      transactionId: 'OPS-C1',
      currency: 'USDT_TRX',
      amount: '25',
      occurredAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/),
      whitelistEntryId: CRYPTO_ENTRY.entryId,
      txHash: 'a3f1c0de9b',
      note: 'Client sent the hash by email',
    });
  });

  it('asks for the transaction hash before sending a crypto entry', async () => {
    const api = scriptApi([]);
    const user = userEvent.setup();
    mount();
    await fillCrypto(user);
    await user.clear(screen.getByLabelText(/Transaction hash/));
    await user.click(save());

    expect(await screen.findByText(/Transaction hash is required/)).toBeInTheDocument();
    expect(api.sent).toHaveLength(0);
  });

  it('says the hash was already entered when the API answers 409 DUPLICATE_TX_HASH', async () => {
    scriptApi([
      {
        status: 409,
        body: {
          code: 'DUPLICATE_TX_HASH',
          message: 'A deposit for this transaction hash was already entered.',
          requestId: 'r',
        },
      },
    ]);
    const user = userEvent.setup();
    mount();
    await fillCrypto(user);
    await user.click(save());

    expect(await screen.findByRole('alert')).toHaveTextContent(/hash has already been entered/);
    expect(screen.queryByRole('status')).toBeNull();
  });
});

describe('ManualEntryPage: after saving', () => {
  it('links to the saved deposit and says it is being matched and credited now', async () => {
    // The deposit is handled the moment it is saved, but not before the answer: crediting waits on
    // RooRooEx. Without saying so, an operator who opens the list straight away sees NEW and wonders.
    scriptApi([{ status: 201, body: SAVED }]);
    const user = userEvent.setup();
    mount();
    await fillFiat(user);
    await user.click(save());

    const status = await screen.findByRole('status');
    expect(status).toHaveTextContent(/matched to a customer and credited now/);
    expect(screen.getByRole('link', { name: /OPS-1/ })).toHaveAttribute(
      'href',
      '/deposits?q=OPS-1',
    );
  });
});
