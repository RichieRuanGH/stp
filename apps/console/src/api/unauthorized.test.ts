import { beforeEach, describe, expect, it, vi } from 'vitest';
import { api, onUnauthorized } from './http';
import { installFakeApi } from '../test/fake-api';

/**
 * What happens when the session dies while the console is open.
 *
 * It dies on a clock, not on a click: `iam.security_policy` ends an idle session after 15
 * minutes, so an operator who reads a deposit, takes a call and comes back is signed out
 * without having done anything. Until this existed the console never found out — every request
 * answered 401, every page rendered as though it simply had no data, and the deposits list told
 * the operator "the API is not connected yet", which sent them looking for a broken server
 * instead of a login box. This is the one place that notices.
 */
describe('a 401 from the API', () => {
  beforeEach(() => {
    installFakeApi();
  });

  it('tells the console it has been signed out', async () => {
    const signedOut = vi.fn();
    const stop = onUnauthorized(signedOut);
    installFakeApi({
      'GET /api/v1/deposits': {
        status: 401,
        body: { code: 'NOT_SIGNED_IN', message: 'Please sign in.' },
      },
    });

    await expect(api.get('/api/v1/deposits')).rejects.toThrow('Please sign in.');
    expect(signedOut).toHaveBeenCalledTimes(1);
    stop();
  });

  it('still rejects, so the caller is not left waiting on a promise that never settles', async () => {
    const stop = onUnauthorized(() => undefined);
    installFakeApi({
      'GET /api/v1/deposits': { status: 401, body: { code: 'NOT_SIGNED_IN', message: 'Gone.' } },
    });

    await expect(api.get('/api/v1/deposits')).rejects.toMatchObject({
      status: 401,
      code: 'NOT_SIGNED_IN',
    });
    stop();
  });

  it('does not fire for a refusal that is not about the session', async () => {
    // A 403 means "you are signed in and may not do this", and a 422 means the database said no.
    // Treating either as a dead session would throw the operator out of a page they belong on.
    const signedOut = vi.fn();
    const stop = onUnauthorized(signedOut);
    installFakeApi({
      'GET /api/v1/deposits': { status: 403, body: { code: 'PERMISSION_DENIED', message: 'No.' } },
      'POST /api/v1/deposits/manual': {
        status: 422,
        body: { code: 'BUSINESS_RULE_REFUSED', message: 'No.' },
      },
    });

    await expect(api.get('/api/v1/deposits')).rejects.toThrow();
    await expect(api.post('/api/v1/deposits/manual', {})).rejects.toThrow();
    expect(signedOut).not.toHaveBeenCalled();
    stop();
  });

  it('does not fire for the session endpoints themselves', async () => {
    /**
     * `GET /auth/me` answers 401 on every cold load of the login page, and `POST /auth/login`
     * answers 401 for a wrong password. Neither is a session ending: the first is the question
     * "is there a session" getting its normal answer, and the second is a failed attempt. A
     * handler firing on them would clear state that is already clear, and on the login page it
     * would fight the form for control of the screen.
     */
    const signedOut = vi.fn();
    const stop = onUnauthorized(signedOut);
    installFakeApi({
      'POST /api/v1/auth/login': {
        status: 401,
        body: { code: 'INVALID_CREDENTIALS', message: 'Wrong.' },
      },
    });

    await expect(api.get('/api/v1/auth/me')).rejects.toThrow();
    await expect(api.post('/api/v1/auth/login', {})).rejects.toThrow();
    expect(signedOut).not.toHaveBeenCalled();
    stop();
  });

  it('stops calling a handler that has been removed', async () => {
    const signedOut = vi.fn();
    onUnauthorized(signedOut)();
    installFakeApi({
      'GET /api/v1/deposits': { status: 401, body: { code: 'NOT_SIGNED_IN', message: 'Gone.' } },
    });

    await expect(api.get('/api/v1/deposits')).rejects.toThrow();
    expect(signedOut).not.toHaveBeenCalled();
  });
});
