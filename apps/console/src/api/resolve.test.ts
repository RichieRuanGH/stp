import { beforeEach, describe, expect, it, vi } from 'vitest';
import { installFakeApi } from '../test/fake-api';
import {
  confirmDepositCredited,
  markDepositFailed,
  rematchDeposit,
  retryDepositCredit,
} from './resolve';

/**
 * The two Waiting Confirm actions at the api boundary.
 *
 * Both are POSTs that change a deposit's status, so what matters here is that the right one is
 * sent to the right place and that the answer reaches the page intact — a page that guessed the
 * new state would start disagreeing with the database the first time a re-match surprised it.
 */
const sentTo = (path: string) => {
  const calls = vi.mocked(globalThis.fetch).mock.calls;
  const call = calls.find(([input]) => String(input).includes(path));
  if (!call) throw new Error(`nothing was sent to ${path}`);
  const [url, init] = call;
  return {
    url: new URL(String(url)),
    method: init?.method ?? 'GET',
    body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null,
  };
};

beforeEach(() => {
  installFakeApi();
});

describe('re-match', () => {
  it('asks the API to match one deposit again', async () => {
    installFakeApi({
      'POST /api/v1/deposits/t-1/rematch': {
        status: 200,
        body: { txnId: 't-1', result: 'MATCHED', status: 'PROCESSING', reason: null },
      },
    });

    const outcome = await rematchDeposit('t-1');

    expect(sentTo('/api/v1/deposits/t-1/rematch').method).toBe('POST');
    expect(outcome).toEqual({
      txnId: 't-1',
      result: 'MATCHED',
      status: 'PROCESSING',
      reason: null,
    });
  });

  it('returns the reason the deposit is still waiting on, rather than assuming success', async () => {
    /**
     * A re-match that finds nothing is a normal answer, not an error: the operator added the
     * wrong account, or the right one to the wrong customer. The page shows what it says — if it
     * assumed the deposit had moved on, the operator would believe a problem was solved.
     */
    installFakeApi({
      'POST /api/v1/deposits/t-2/rematch': {
        status: 200,
        body: {
          txnId: 't-2',
          result: 'MULTIPLE_CUSTOMERS',
          status: 'WAITING_CONFIRM',
          reason: 'MULTIPLE_CUSTOMERS',
        },
      },
    });

    const outcome = await rematchDeposit('t-2');
    expect(outcome.status).toBe('WAITING_CONFIRM');
    expect(outcome.reason).toBe('MULTIPLE_CUSTOMERS');
  });

  it('passes a lost race through as an error for the page to show', async () => {
    // Two operators on the same row. The API names the status it is actually in, and that
    // message is the only useful thing to say — "reload" without it is not advice.
    installFakeApi({
      'POST /api/v1/deposits/t-3/rematch': {
        status: 409,
        body: {
          code: 'STATUS_CHANGED_MEANWHILE',
          message: 'This deposit is now FAILED, not WAITING_CONFIRM. Reload and try again.',
        },
      },
    });

    await expect(rematchDeposit('t-3')).rejects.toMatchObject({
      status: 409,
      code: 'STATUS_CHANGED_MEANWHILE',
    });
  });
});

describe('mark failed', () => {
  it('sends the reason the operator typed', async () => {
    installFakeApi({
      'POST /api/v1/deposits/t-4/fail': { status: 200, body: { txnId: 't-4', status: 'FAILED' } },
    });

    await markDepositFailed('t-4', 'Payment was recalled by the sender');

    const { method, body } = sentTo('/api/v1/deposits/t-4/fail');
    expect(method).toBe('POST');
    expect(body).toEqual({ reason: 'Payment was recalled by the sender' });
  });
});

describe('the new actions', () => {
  it('names the customer when more than one fits', async () => {
    installFakeApi({
      'POST /api/v1/deposits/t-3/rematch': {
        status: 200,
        body: { txnId: 't-3', result: 'MATCHED', status: 'PROCESSING', reason: null },
      },
    });
    await rematchDeposit('t-3', 'c-9');
    expect(sentTo('/api/v1/deposits/t-3/rematch').body).toEqual({ customerId: 'c-9' });
  });

  it('sends the transaction id the operator found on Integral', async () => {
    installFakeApi({
      'POST /api/v1/deposits/t-4/confirm-credited': { status: 200, body: { txnId: 't-4' } },
    });
    await confirmDepositCredited('t-4', '3545504938');
    expect(sentTo('/api/v1/deposits/t-4/confirm-credited').body).toEqual({
      rooRooTransactionId: '3545504938',
    });
  });

  it('sends again only when asked to', async () => {
    installFakeApi({
      'POST /api/v1/deposits/t-5/retry': {
        status: 200,
        body: { txnId: 't-5', status: 'DONE', reason: null },
      },
    });
    await retryDepositCredit('t-5');
    expect(sentTo('/api/v1/deposits/t-5/retry').body).toEqual({});
    await retryDepositCredit('t-5', true);
    const calls = vi
      .mocked(globalThis.fetch)
      .mock.calls.filter(([u]) => String(u).includes('t-5/retry'));
    expect(JSON.parse(String(calls[1]?.[1]?.body))).toEqual({ resend: true });
  });
});
