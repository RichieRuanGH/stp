import { describe, expect, it } from 'vitest';
import { integralTicket, type TransferRequest } from './client';
import type { TokenStore } from './auth';
import { HttpRooRooExClient } from './http-client';
import { totpAt } from './totp';

describe('TOTP', () => {
  it('matches the RFC 6238 SHA-1 test vectors', () => {
    // RFC 6238 appendix B, secret "12345678901234567890", 8 digits; 6 digits are the last six.
    const key = Buffer.from('12345678901234567890', 'ascii');
    expect(totpAt(key, Math.floor(59 / 30))).toBe('287082');
    expect(totpAt(key, Math.floor(1111111109 / 30))).toBe('081804');
    expect(totpAt(key, Math.floor(1234567890 / 30))).toBe('005924');
  });
});

const REQUEST: TransferRequest = {
  ledger: { provider: 'BROKER1', cptyOrg: 'ROOROO', cptyAccount: 'ROOROO' },
  currency: 'ETH',
  amount: '1.33',
  reference: '01a11950-524f-7fe3-ae73-29a973429c6e',
};

const JWT = `x.${Buffer.from(JSON.stringify({ exp: 4_000_000_000 })).toString('base64url')}.y`;

/** Integral's answers, copied from the saved responses in the UAT collection (2026-10-13). */
const OK = {
  status: 'OK',
  errorCode: null,
  responseTuples: null,
  ccy: 'ETH',
  balance: '115.87111111',
  available: '115.87111111',
  transactionId: '3544734005',
};
const CREDENTIALS_ERROR = {
  status: 'ERROR',
  errorCode: 'Account.ValidationError.Invalid.User.Credentials',
  responseTuples: null,
  ccy: null,
  balance: null,
  available: null,
  transactionId: null,
};

/** Integral, answering the transfer with what the test says; records every request it got. */
function integral(
  transfer: () => Response,
  options: { newId?: () => Response; login?: () => Response } = {},
) {
  const seen: { url: string; body: string }[] = [];
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    seen.push({ url, body: String(init?.body ?? '') });
    if (url.endsWith('/login/token/mfa')) {
      return (
        options.login?.() ??
        Response.json({
          status: 'OK',
          errorCode: 'INFO_2FA_CODE_REQUIRED',
          verificationToken: 'vt',
        })
      );
    }
    if (url.endsWith('/verify/token/MFAToken')) {
      return Response.json({ status: 'OK', errorCode: null }, { headers: { Authorization: JWT } });
    }
    if (url.endsWith('/getNewExternalTxId')) return options.newId?.() ?? new Response('3544734004');
    return transfer();
  }) as typeof fetch;
  const client = new HttpRooRooExClient({
    baseUrl: 'https://uat.fxinside.net/fxi',
    credentials: { org: 'BROKER1', user: 'robot', password: 'pa55word' },
    otp: { next: async () => '123456' },
    fetch: fetchFn,
  });
  const sentTransfer = () => {
    const s = seen.find((x) => /(deposit|withdraw)Amount$/.test(x.url));
    return s ? (JSON.parse(s.body) as Record<string, unknown>) : null;
  };
  return { client, seen, sentTransfer };
}

describe('integralTicket', () => {
  it('is short, letters, digits and a hyphen, because Integral refuses a ticket as long as a UUID', () => {
    const ticket = integralTicket('01a13853-d9d3-71da-bfb5-bc070fa20ec5');
    expect(ticket).toBe('STP-0fa20ec5');
    expect(ticket).toMatch(/^STP-[A-Za-z0-9]{8}$/);
    expect(ticket.length).toBe(12);
  });

  it('is the same every time for the same reference', () => {
    const ref = '01a13853-d9d3-71da-bfb5-bc070fa20ec5';
    expect(integralTicket(ref)).toBe(integralTicket(ref));
  });
});

describe('HttpRooRooExClient.deposit', () => {
  it('confirms a credit from the answer itself, in one call', async () => {
    const { client } = integral(() => Response.json(OK));
    const result = await client.deposit(REQUEST);

    expect(result.outcome).toBe('CONFIRMED');
    if (result.outcome !== 'CONFIRMED') return;
    expect(result.externalTransactionId).toBe('3544734004');
    // Integral's own id is the key; the external one is ours and unrelated to it.
    expect(result.confirmed).toMatchObject({
      currency: 'ETH',
      amount: '1.33',
      eventId: '3544734005',
      balance: '115.87111111',
      available: '115.87111111',
    });
    expect(result.calls).toHaveLength(1);
    expect(result.calls[0]).toMatchObject({ kind: 'TRANSFER', result: 'SUCCESS', error: null });
  });

  it('does not take a null errorCode on a success for a failure', async () => {
    // `errorCode` is present and null on every OK answer; reading its presence as an error would
    // refuse every credit that went through.
    const { client } = integral(() => Response.json(OK));
    expect((await client.deposit(REQUEST)).outcome).toBe('CONFIRMED');
  });

  it('sends the ledger, the plain password and the OTP, and never records the last two', async () => {
    const { client, sentTransfer } = integral(() => Response.json(OK));
    const result = await client.deposit(REQUEST);

    expect(sentTransfer()).toEqual({
      provider: 'BROKER1',
      cptyOrg: 'ROOROO',
      cptyAccount: 'ROOROO',
      ccy: 'ETH',
      amount: '1.33',
      notes: '',
      ticket: 'STP-73429c6e',
      externalTransactionId: '3544734004',
      pword: 'pa55word',
      otp: '123456',
    });
    const recorded = JSON.stringify(result.calls);
    expect(recorded).not.toContain('pa55word');
    expect(recorded).not.toContain('123456');
    expect(recorded).not.toMatch(/pword/);
  });

  it('calls an HTTP 200 with status ERROR a refusal, and logs it as one', async () => {
    // How Integral refuses: a 200, not an HTTP error. Nothing moved, so a retry is safe.
    const { client } = integral(() => Response.json(CREDENTIALS_ERROR));
    const result = await client.deposit(REQUEST);

    expect(result.outcome).toBe('REJECTED');
    expect(result.calls[0]).toMatchObject({ httpStatus: 200, result: 'FATAL' });
    if (result.outcome === 'REJECTED') {
      expect(result.reason).toContain('Account.ValidationError.Invalid.User.Credentials');
    }
  });

  it('does not treat an ERROR it does not recognise as a refusal', async () => {
    // Only a validation error is known to have left the balance alone.
    const { client } = integral(() =>
      Response.json({ ...CREDENTIALS_ERROR, errorCode: 'Account.Error.Something.Else' }),
    );
    const result = await client.deposit(REQUEST);
    expect(result.outcome).toBe('UNKNOWN');
    expect(result.calls[0]).toMatchObject({ result: 'RETRYABLE' });
  });

  it('calls a 5xx unknown, so it is never sent again blindly', async () => {
    const { client } = integral(() => new Response('oops', { status: 502 }));
    expect((await client.deposit(REQUEST)).outcome).toBe('UNKNOWN');
  });

  it('calls an answer that is not JSON unknown', async () => {
    const { client } = integral(() => new Response('<html>gateway</html>', { status: 200 }));
    expect((await client.deposit(REQUEST)).outcome).toBe('UNKNOWN');
  });

  it('calls an OK without a transaction id applied but unconfirmed', async () => {
    const { client } = integral(() => Response.json({ ...OK, transactionId: null }));
    const result = await client.deposit(REQUEST);

    expect(result.outcome).toBe('APPLIED_UNCONFIRMED');
    // The call itself succeeded, which is what stops the deposit being marked failed.
    expect(result.calls[0]).toMatchObject({ result: 'SUCCESS', error: null });
  });

  it('reports the currency Integral booked, so a difference can be seen', async () => {
    const { client } = integral(() => Response.json({ ...OK, ccy: 'BTC' }));
    const result = await client.deposit(REQUEST);
    expect(result.outcome === 'CONFIRMED' && result.confirmed.currency).toBe('BTC');
  });

  it('sends nothing when the attempt cannot be recorded first', async () => {
    const { client, seen } = integral(() => Response.json(OK));
    await expect(
      client.deposit(REQUEST, {
        beforeSend: async () => {
          throw new Error('database down');
        },
      }),
    ).rejects.toThrow('database down');
    expect(seen.some((s) => s.url.endsWith('/depositAmount'))).toBe(false);
  });
});

describe('HttpRooRooExClient balances', () => {
  it('drops thousands separators and keeps only plain decimals', async () => {
    const { client } = integral(() =>
      Response.json({ ...OK, balance: '304,646.38', available: '-12.5' }),
    );
    const result = await client.deposit(REQUEST);
    expect(result.outcome === 'CONFIRMED' && result.confirmed).toMatchObject({
      balance: '304646.38',
      available: '-12.5',
    });
  });

  it('leaves out a balance it cannot read as a decimal, rather than guessing', async () => {
    const { client } = integral(() => Response.json({ ...OK, balance: 'n/a', available: null }));
    const result = await client.deposit(REQUEST);
    expect(result.outcome === 'CONFIRMED' && result.confirmed).toMatchObject({
      balance: null,
      available: null,
    });
  });
});

describe('HttpRooRooExClient.withdraw', () => {
  it('uses withdrawAmount and reads the answer the same way', async () => {
    const { client, seen } = integral(() => Response.json({ ...OK, transactionId: '3544738196' }));
    const result = await client.withdraw(REQUEST);

    expect(result.outcome).toBe('CONFIRMED');
    expect(seen.some((s) => s.url.endsWith('/withdrawAmount'))).toBe(true);
    expect(seen.some((s) => s.url.endsWith('/depositAmount'))).toBe(false);
  });
});

describe('HttpRooRooExClient before anything is sent', () => {
  it.each([
    ['plain text', () => new Response('3544734004')],
    ['a JSON string', () => new Response('"3544734004"')],
    ['a JSON object', () => Response.json({ externalTxId: '3544734004' })],
  ])('reads the external transaction id from %s', async (_form, newId) => {
    const { client } = integral(() => Response.json(OK), { newId });
    const result = await client.deposit(REQUEST);
    expect(result.externalTransactionId).toBe('3544734004');
  });

  it('sends nothing when there is no external transaction id', async () => {
    const { client, sentTransfer } = integral(() => Response.json(OK), {
      newId: () => new Response('', { status: 500 }),
    });
    const result = await client.deposit(REQUEST);
    expect(result.outcome).toBe('NOT_SENT');
    expect(sentTransfer()).toBeNull();
  });

  it("says why sign-in failed, from Integral's own codes and never the credentials", async () => {
    const { client, sentTransfer } = integral(() => Response.json(OK), {
      login: () =>
        Response.json({
          status: 'ERROR',
          errorCode: 'Login.Invalid.Credentials',
          verificationToken: null,
        }),
    });
    const result = await client.deposit(REQUEST);

    expect(result.outcome).toBe('NOT_SENT');
    if (result.outcome === 'NOT_SENT') {
      expect(result.reason).toContain('Login.Invalid.Credentials');
      expect(result.reason).not.toContain('pa55word');
    }
    expect(sentTransfer()).toBeNull();
  });
});

describe('HttpRooRooExClient session token store', () => {
  /** A store that remembers one token, and counts what was asked of it. */
  function memoryStore(initial: { value: string; expiresAt: number } | null) {
    let held = initial;
    const calls = { load: 0, save: 0, clear: 0 };
    const store: TokenStore = {
      load: async () => {
        calls.load += 1;
        return held;
      },
      save: async (value, expiresAt) => {
        calls.save += 1;
        held = { value, expiresAt };
      },
      clear: async () => {
        calls.clear += 1;
        held = null;
      },
    };
    return { store, calls, held: () => held };
  }

  function clientWith(store: TokenStore) {
    const seen: string[] = [];
    const fetchFn = (async (input: RequestInfo | URL) => {
      const url = String(input);
      seen.push(url);
      if (url.endsWith('/login/token/mfa')) {
        return Response.json({
          status: 'OK',
          errorCode: 'INFO_2FA_CODE_REQUIRED',
          verificationToken: 'vt',
        });
      }
      if (url.endsWith('/verify/token/MFAToken')) {
        return Response.json(
          { status: 'OK', errorCode: null },
          { headers: { Authorization: JWT } },
        );
      }
      if (url.endsWith('/getNewExternalTxId')) return new Response('3544734004');
      return Response.json(OK);
    }) as typeof fetch;
    const client = new HttpRooRooExClient({
      baseUrl: 'https://uat.fxinside.net/fxi',
      credentials: { org: 'BROKER1', user: 'robot', password: 'pa55word' },
      otp: { next: async () => '123456' },
      tokenStore: store,
      fetch: fetchFn,
    });
    return { client, seen };
  }

  const signedIn = (seen: string[]) => seen.filter((u) => u.endsWith('/login/token/mfa')).length;

  it('reuses a stored token instead of signing in, so no OTP is spent', async () => {
    const { store } = memoryStore({ value: 'stored-token', expiresAt: Date.now() + 3_600_000 });
    const { client, seen } = clientWith(store);

    expect((await client.deposit(REQUEST)).outcome).toBe('CONFIRMED');
    expect(signedIn(seen)).toBe(0);
  });

  it('signs in when the stored token is about to expire, and stores the new one', async () => {
    const { store, calls, held } = memoryStore({ value: 'old', expiresAt: Date.now() + 60_000 });
    const { client, seen } = clientWith(store);

    expect((await client.deposit(REQUEST)).outcome).toBe('CONFIRMED');
    expect(signedIn(seen)).toBe(1);
    expect(calls.save).toBe(1);
    expect(held()?.value).toBe(JWT);
  });

  it('signs in once and keeps the token for the next call', async () => {
    const { store, calls } = memoryStore(null);
    const { client, seen } = clientWith(store);

    await client.deposit(REQUEST);
    await client.deposit(REQUEST);
    expect(signedIn(seen)).toBe(1);
    expect(calls.save).toBe(1);
  });

  it('checkLogin signs in for real even with a good token stored, and reports the expiry', async () => {
    const { store, calls } = memoryStore({
      value: 'stored-token',
      expiresAt: Date.now() + 3_600_000,
    });
    const { client, seen } = clientWith(store);

    const checked = await client.checkLogin();
    expect(signedIn(seen)).toBe(1);
    expect(calls.save).toBe(1);
    expect(checked.ok && checked.expiresAt.getTime()).toBe(4_000_000_000 * 1000);
  });

  it("checkLogin says why a sign-in failed, with Integral's codes and no secret", async () => {
    const { store } = memoryStore(null);
    const failing = new HttpRooRooExClient({
      baseUrl: 'https://uat.fxinside.net/fxi',
      credentials: { org: 'BROKER1', user: 'robot', password: 'pa55word' },
      otp: { next: async () => '123456' },
      tokenStore: store,
      fetch: (async () =>
        Response.json({ status: 'ERROR', errorCode: 'Login.Invalid.Credentials' })) as typeof fetch,
    });

    const checked = await failing.checkLogin();
    expect(checked.ok).toBe(false);
    if (!checked.ok) {
      expect(checked.reason).toContain('Login.Invalid.Credentials');
      expect(checked.reason).not.toContain('pa55word');
    }
  });

  it('keeps going on a store that cannot be read or written', async () => {
    const broken: TokenStore = {
      load: async () => {
        throw new Error('database down');
      },
      save: async () => {
        throw new Error('database down');
      },
      clear: async () => {
        throw new Error('database down');
      },
    };
    const { client } = clientWith(broken);
    expect((await client.deposit(REQUEST)).outcome).toBe('CONFIRMED');
  });
});
